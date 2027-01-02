/**
 * A fake cloud for the tests of the apply graph. It refuses to delete a
 * resource while another resource that blocks the delete still uses it. It
 * refuses a create or update that uses a resource that does not exist, or a
 * key that a rotate revoked. A source's key lives outside the cloud, and is
 * never revoked.
 */
import * as v from "valibot";
import {
  credentialSourceResource,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  type BaseResource,
  type ResourceType,
} from "./resources";
import { expect } from "vitest";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "./in-memory-runtime";

export type TypeInfo = {
  deletes?: string;
  /** The types whose delete this type blocks. */
  blocks: string[];
  /**
   * Whether the type has a generated name, which makes a replace
   * create-first.
   */
  createFirst?: boolean;
  /** The provider assigns the key. Only a searchable type supports lookup by rid. */
  assigned?: "searchable" | "opaque";
  /**
   * Whether the type issues a credential, `Key`, which create returns and
   * a rotate replaces. A rotate revokes the previous key.
   */
  producer?: boolean;
  /**
   * Whether the type is a credential source, whose key deploy loads and
   * never rotates. Its resources are not in the cloud, take no params from
   * their dependencies, and take no contributions. Their dependents use
   * only their key. Other types do not block their delete.
   */
  source?: boolean;
  /**
   * Gives the type an output `revision`, which its schema does not call
   * immutable, and says whether an update changes it. Plan cannot tell the
   * two apart. The type also gets an immutable output, `serial`.
   */
  revision?: "moves" | "stays";
};

/**
 * A dependency of a resource. A `key` dependency's name is an immutable
 * param, so that a new name replaces the dependent. Any other is a param
 * that an update changes. With `credential`, the resource also takes the
 * `Key` of the dependency, a producer, in a param that an update changes.
 * With `output`, it also takes that output of the dependency, whose type has
 * a `revision`. The param is immutable for a `key` dependency. A dependency
 * that closes a cycle takes no output.
 */
export type Dep = {
  id: string;
  key: boolean;
  credential?: boolean;
  output?: "revision" | "serial";
};
export type CodeResource = {
  id: string;
  type: string;
  deps: Dep[];
  value?: string;
  /** Whether the value is in a sensitive param, `password`. */
  hidden?: boolean;
};
export type Scenario = {
  types: Record<string, TypeInfo>;
  old: CodeResource[];
  next: CodeResource[];
  /** The resources that the next code replaces, by a change of path. */
  forced: string[];
};

type Live = {
  rid: string;
  type: string;
  path: string;
  value?: string;
  hidden?: boolean;
  keys: string[];
  links: string[];
  /** The keys of producers that the resource has in its params. */
  secrets: string[];
  /** The outputs of other resources that the resource has in its params. */
  taken: string[];
  outputKeys: string[];
  /** How often an update changed the resource, for a type that `moves`. */
  revision: number;
  /** A number that only this instance has. */
  serial: number;
};

/** An ID can be the name of a property that every object has. */
const pathOf = (paths: Record<string, string>, id: string) =>
  Object.hasOwn(paths, id) ? paths[id]! : "/";

export type Op = "create" | "update" | "delete" | "rotate";

/** A fake cloud for the types of a scenario, keyed by physical name. */
export function defineWorld(
  types: Record<string, TypeInfo>,
  hooks?: {
    before(op: Op | "read", id: string): void | Promise<void>;
    after(op: Op): void;
  },
) {
  const live = new Map<string, Live>();
  const calls: string[] = [];
  /**
   * Operations, as `"<op> <rid>"`, that fail once, the first time the cloud
   * receives them.
   */
  const failing = new Set<string>();
  /**
   * Updates, as `"update <rid>"`, that the cloud makes only once their
   * promise resolves.
   */
  const held = new Map<string, Promise<void>>();
  /** The live key of each producer, by its name. */
  const issued = new Map<string, string>();
  let count = 0;
  let serials = 0;
  const issue = (name: string) => {
    count += 1;
    const key = `${name}#${count}`;
    issued.set(name, key);
    return key;
  };
  const assertLive = (name: string, secrets: string[]) => {
    const revoked = secrets.find(
      (key) =>
        typeof key !== "string" ||
        issued.get(key.slice(0, key.lastIndexOf("#"))) !== key,
    );
    if (revoked) throw new Error(`${name} uses ${revoked}, which is revoked`);
  };
  const typeOf = (name: string) => `test/apply-graph/${name}` as ResourceType;
  const blocks = (user: Live, name: string) =>
    types[user.type]!.blocks.includes(live.get(name)!.type) &&
    [...user.keys, ...user.links].includes(name);
  const fail = (op: Op, rid: string) => {
    if (failing.delete(`${op} ${rid}`)) {
      if (op === "delete") {
        throw new ResourceDeletionRefusedError(`delete ${rid} failed`);
      }
      throw new Error(`${op} ${rid} failed`);
    }
  };
  const assertExist = (name: string, names: string[]) => {
    const missing = names.find((used) => !live.has(used));
    if (missing)
      throw new Error(`${name} uses ${missing}, which does not exist`);
  };

  const outputOf = (item: Live, output: "revision" | "serial") =>
    `${item.rid}@${item.serial}${output === "revision" ? `.${item.revision}` : ""}`;
  const takenBy = (params: any): string[] => [
    ...(params.outputKeys ?? []),
    ...(params.outputLinks ?? []),
  ];

  const isSource = (type: string) => Boolean(types[type]!.source);

  // For the benchmarks: each provider call waits `latency` milliseconds
  // first, and `peakInFlight` is the most calls that were in progress at
  // once.
  const load = { latency: 0, inFlight: 0, peakInFlight: 0 };
  const slow =
    (call: (...args: any[]) => Promise<any>, op: Op | "read") =>
    async (...args: any[]) => {
      load.inFlight += 1;
      load.peakInFlight = Math.max(load.peakInFlight, load.inFlight);
      try {
        if (load.latency > 0) {
          await new Promise((resolve) => setTimeout(resolve, load.latency));
        }
        if (hooks) {
          await hooks.before(op, args[0].rid ?? live.get(args[0].name)?.rid);
        }
        const result = await call(...args);
        if (op !== "read") hooks?.after(op);
        return result;
      } finally {
        load.inFlight -= 1;
      }
    };
  const withLoad = (Class: any) =>
    class extends Class {
      constructor(...args: any[]) {
        super(...args);
        for (const op of ["create", "read", "update", "delete"] as const) {
          if (this[op]) this[op] = slow(this[op], op);
        }
        if (this.rotate) this.rotate = { Key: slow(this.rotate.Key, "rotate") };
      }
    };

  const classes = Object.fromEntries(
    Object.entries(types).map(([name, info]) => {
      if (info.source) {
        const Source = (credentialSourceResource as any)({
          type: typeOf(name),
          deletes: false,
          provider: "test",
        })
          .defineSchema({
            name: {
              presence: "required",
              propertyType: "param",
              value: v.string(),
            },
            revision: {
              presence: "required",
              propertyType: "computed",
              value: v.string(),
            },
            value: { propertyType: "credential", value: v.string() },
          })
          .defineOperations({
            // Deploy reads every source, but loads a key only when it does
            // not hold it already, which a deploy in the same process does.
            read: async (params: any) => {
              issued.set(params.name, `${params.name}#source`);
              return { revision: "1" };
            },
            loadCredential: async (state: any) => {
              calls.push(`load ${state.name}`);
              return issued.get(state.name)!;
            },
          });
        return [name, Source];
      }
      const Class = resource({
        type: typeOf(name),
        deletes: info.deletes ?? false,
        provider: "test",
        replaceCreatesFirst: info.assigned === "opaque",
        blocksDeleteOf: info.blocks
          .filter((other) => !isSource(other))
          .map(typeOf),
      })
        .defineSchema({
          name: {
            presence: "required",
            propertyType: info.assigned ? "computed" : "param",
            ...(info.assigned ? { immutable: true } : {}),
            primaryKey: true,
            value: v.string(),
            ...(info.createFirst ? { physicalName: { maxLength: 64 } } : {}),
          },
          rid: {
            presence: "required",
            propertyType: "param",
            value: v.string(),
          },
          path: {
            presence: "required",
            propertyType: "param",
            immutable: true,
            value: v.string(),
          },
          value: {
            presence: "optional",
            propertyType: "param",
            value: v.string(),
          },
          password: {
            presence: "optional",
            propertyType: "param",
            sensitive: true,
            value: v.string(),
          },
          keys: {
            presence: "optional",
            propertyType: "param",
            immutable: true,
            value: v.array(v.string()),
          },
          links: {
            presence: "optional",
            propertyType: "param",
            value: v.array(v.string()),
            collect: (items: string[][]) => items.flat(),
          },
          secrets: {
            presence: "optional",
            propertyType: "param",
            sensitive: true,
            value: v.array(v.string()),
            collect: (items: string[][]) => items.flat(),
          },
          outputKeys: {
            presence: "optional",
            propertyType: "param",
            immutable: true,
            value: v.array(v.string()),
          },
          outputLinks: {
            presence: "optional",
            propertyType: "param",
            value: v.array(v.string()),
          },
          ...(info.revision
            ? {
                revision: {
                  presence: "required",
                  propertyType: "computed",
                  value: v.string(),
                },
                serial: {
                  presence: "required",
                  propertyType: "computed",
                  immutable: true,
                  value: v.string(),
                },
              }
            : {}),
          ...(info.producer
            ? { Key: { propertyType: "credential", value: v.string() } }
            : {}),
        } as any)
        .defineOperations({
          ...(info.assigned === "searchable"
            ? {
                find: async (params: any): Promise<any> => {
                  const matches = [...live].filter(
                    ([, item]) => item.type === name && item.rid === params.rid,
                  );
                  if (!matches.length) {
                    throw new ResourceNotFoundError(params.rid);
                  }
                  if (matches.length > 1) {
                    throw new Error("ambiguous " + params.rid);
                  }
                  return { name: matches[0]![0] };
                },
              }
            : {}),
          create: async (params: any) => {
            if (info.assigned) {
              params = { ...params, name: "assigned-" + (serials + 1) };
            }
            fail("create", params.rid);
            assertExist(params.name, [...params.keys, ...params.links]);
            assertLive(params.name, params.secrets ?? []);
            if (live.has(params.name)) {
              throw new Error(`${params.name} already exists`);
            }
            live.set(params.name, {
              rid: params.rid,
              type: name,
              path: params.path,
              ...(params.value !== undefined ? { value: params.value } : {}),
              ...(params.password !== undefined
                ? { value: params.password, hidden: true }
                : {}),
              keys: params.keys,
              links: params.links,
              secrets: params.secrets ?? [],
              taken: takenBy(params),
              outputKeys: params.outputKeys ?? [],
              revision: 0,
              serial: ++serials,
            });
            calls.push(`create ${params.rid}`);
            if (info.assigned) return { name: params.name };
            // A producer returns its key, which the schema above declares.
            return (
              info.producer ? { Key: issue(params.name) } : undefined
            ) as any;
          },
          ...(info.producer
            ? {
                rotate: {
                  Key: async (key: any) => {
                    if (!live.has(key.name)) {
                      throw new Error(`${key.name} does not exist`);
                    }
                    fail("rotate", live.get(key.name)!.rid);
                    calls.push(`rotate ${live.get(key.name)!.rid}`);
                    return issue(key.name);
                  },
                },
              }
            : {}),
          read: async (key: any) => {
            const found = live.get(key.name);
            if (!found)
              throw new ResourceNotFoundError(`${key.name} not found`);
            return {
              name: key.name,
              rid: found.rid,
              path: found.path,
              ...(found.value !== undefined
                ? { [found.hidden ? "password" : "value"]: found.value }
                : {}),
              keys: found.keys,
              links: found.links,
              ...(info.revision
                ? {
                    revision: outputOf(found, "revision"),
                    serial: outputOf(found, "serial"),
                  }
                : {}),
            } as any;
          },
          update: async (key: any, patch: any, params: any) => {
            await held.get(`update ${params.rid}`);
            fail("update", params.rid);
            const found = live.get(key.name);
            if (!found) throw new Error(`${key.name} does not exist`);
            assertExist(key.name, params.links);
            // The patch has the value of each credential that it changes,
            // and `undefined` where the resource already has the key.
            if (patch.secrets !== undefined) {
              const secrets = (patch.secrets as (string | undefined)[]).map(
                (secret, index) => secret ?? found.secrets[index]!,
              );
              assertLive(key.name, secrets);
              found.secrets = secrets;
            }
            const value = patch.value ?? patch.password;
            if (value !== undefined) found.value = value;
            found.links = params.links;
            found.taken = takenBy(params);
            if (info.revision === "moves") found.revision += 1;
            calls.push(`update ${params.rid}`);
          },
          delete: async (key: any) => {
            const found = live.get(key.name);
            if (!found)
              throw new ResourceNotFoundError(`${key.name} not found`);
            fail("delete", found.rid);
            const user = [...live.entries()].find(
              ([other, item]) => other !== key.name && blocks(item, key.name),
            );
            if (user) {
              throw new Error(`${found.rid} is in use by ${user[1].rid}`);
            }
            live.delete(key.name);
            issued.delete(key.name);
            calls.push(`delete ${found.rid}`);
          },
        });
      return [name, withLoad(Class)];
    }),
  );
  const registry = createResourceRegistry(Object.values(classes) as any);

  /**
   * Declares the resources of `code`, in its order. A dependency on a
   * resource that comes later is a contribution, which makes a cycle.
   */
  function declare(code: CodeResource[], paths: Record<string, string>) {
    const byId = new Map<string, BaseResource>();
    const typeById = new Map(code.map(({ id, type }) => [id, type]));
    // Each sensitive param costs a slow hash, so only give one that is used.
    const issues = Object.values(types).some((t) => t.producer || t.source);
    const secretsOf = (used: Dep[]) =>
      issues
        ? { secrets: used.filter((dep) => dep.credential).map(secret) }
        : {};
    const inCloud = (dep: Dep) => !isSource(typeById.get(dep.id)!);
    const ref = (dep: Dep) => byId.get(dep.id)!.outputRef("name");
    const secret = (dep: Dep) => {
      const credentials = byId.get(dep.id)!.credentials as any;
      return inCloud(dep) ? credentials.Key : credentials.value;
    };
    /** The params that take outputs, if any dependency gives one. */
    const outputParams = (declared: Dep[]) => {
      const taken = (key: boolean) =>
        declared
          .filter((dep) => dep.output && dep.key === key)
          .map((dep) => (byId.get(dep.id) as any).outputRef(dep.output));
      const [outputKeys, outputLinks] = [taken(true), taken(false)];
      return {
        ...(outputKeys.length > 0 ? { outputKeys } : {}),
        ...(outputLinks.length > 0 ? { outputLinks } : {}),
      };
    };
    for (const { id, type, deps, value, hidden } of code) {
      const info = types[type]!;
      const declared = deps.filter((dep) => byId.has(dep.id));
      const Class = classes[type] as any;
      const instance: BaseResource = info.source
        ? new Class(id, { config: { name: id } })
        : new Class(id, {
            config: {
              ...(info.createFirst || info.assigned ? {} : { name: id }),
              rid: id,
              path: pathOf(paths, id),
              ...(value !== undefined
                ? { [hidden ? "password" : "value"]: value }
                : {}),
              keys: declared.filter((dep) => dep.key && inCloud(dep)).map(ref),
              links: declared
                .filter((dep) => !dep.key && inCloud(dep))
                .map(ref),
              ...secretsOf(declared),
              ...outputParams(declared),
            },
          });
      for (const dep of declared) instance.dependOn(byId.get(dep.id)!);
      byId.set(id, instance);
    }
    for (const [index, { id, type, deps }] of code.entries()) {
      const forward = deps.filter(
        (dep) => code.findIndex((resource) => resource.id === dep.id) > index,
      );
      if (forward.length > 0 && !isSource(type)) {
        byId.get(id)!.contribute({
          links: forward.filter(inCloud).map(ref),
          ...secretsOf(forward),
        } as any);
      }
    }
    return [...byId.values()];
  }

  /**
   * Lists the ways in which the cloud does not match `code`. These are a
   * resource that is missing, has the wrong path, uses other resources than
   * its dependencies, has other keys than the live keys of its producers, or
   * has an output of another resource as it was before a change, and a
   * resource that the code does not declare or that has more than one
   * instance.
   */
  function mismatches(
    code: CodeResource[],
    paths: Record<string, string>,
    untracked?: string,
  ) {
    const problems: string[] = [];
    const nameOf = (rid: string) =>
      [...live.entries()].find(
        ([key, item]) => key !== untracked && item.rid === rid,
      )?.[0];
    for (const { id, type, deps } of code) {
      if (isSource(type)) continue;
      const name = nameOf(id);
      const found = name && live.get(name);
      if (!found) {
        problems.push(`${id} is missing`);
        continue;
      }
      if (found.path !== pathOf(paths, id))
        problems.push(`${id} has an old path`);
      const sources = new Set(
        code.filter(({ type }) => isSource(type)).map(({ id }) => id),
      );
      const uses = [...found.keys, ...found.links].sort();
      const expected = deps
        .filter((dep) => !sources.has(dep.id))
        .map((dep) => nameOf(dep.id))
        .sort();
      if (JSON.stringify(uses) !== JSON.stringify(expected)) {
        problems.push(`${id} uses ${uses}, not ${expected}`);
      }
      const held = [...found.secrets].sort();
      const current = deps
        .filter((dep) => dep.credential)
        .map((dep) =>
          issued.get(sources.has(dep.id) ? dep.id : nameOf(dep.id)!),
        )
        .sort();
      if (JSON.stringify(held) !== JSON.stringify(current)) {
        problems.push(`${id} holds ${held}, not ${current}`);
      }
      // A dependency on a resource that comes later takes no output.
      const index = code.findIndex((resource) => resource.id === id);
      const outputs = deps
        .filter(
          (dep) =>
            dep.output &&
            code.findIndex((resource) => resource.id === dep.id) < index &&
            nameOf(dep.id),
        )
        .map((dep) => outputOf(live.get(nameOf(dep.id)!)!, dep.output!))
        .sort();
      if (JSON.stringify([...found.taken].sort()) !== JSON.stringify(outputs)) {
        problems.push(`${id} has ${found.taken}, not ${outputs}`);
      }
    }
    const ids = new Set(code.map(({ id }) => id));
    const counts = new Map<string, number>();
    for (const [key, { rid }] of live) {
      if (key === untracked) continue;
      counts.set(rid, (counts.get(rid) ?? 0) + 1);
      if (!ids.has(rid)) problems.push(`${rid} is left over`);
    }
    for (const [rid, count] of counts) {
      if (count > 1) problems.push(`${rid} has ${count} instances`);
    }
    return problems;
  }

  /**
   * Lists the resources of `code`, other than those in `skipped`, that hold
   * a key that a rotate revoked. Only the newest instance of each counts: an
   * older one is a retired instance that the cleanup deletes. A resource
   * that is missing holds nothing.
   */
  function revokedHeld(code: CodeResource[], skipped: ReadonlySet<string>) {
    const newest = new Map<string, Live>();
    for (const item of live.values()) newest.set(item.rid, item);
    const problems: string[] = [];
    for (const { id } of code) {
      const item = newest.get(id);
      if (skipped.has(id) || !item) continue;
      const revoked = item.secrets.filter(
        (key) => issued.get(key.slice(0, key.lastIndexOf("#"))) !== key,
      );
      if (revoked.length > 0) problems.push(`${id} holds ${revoked}`);
    }
    return problems;
  }

  /**
   * Lists every instance in the cloud that holds a key that a rotate
   * revoked, as `<rid>@<serial> holds <keys>`: retired instances and
   * resources that the code no longer declares as well as the newest. After
   * a deploy that succeeded, each of them still serves an obsolete value,
   * since the cleanup should have deleted every instance that it retired.
   * The cloud has no resource that deploy keeps on purpose, so none is
   * excepted.
   */
  function revokedReachable() {
    const problems: string[] = [];
    for (const item of live.values()) {
      const revoked = item.secrets.filter(
        (key) => issued.get(key.slice(0, key.lastIndexOf("#"))) !== key,
      );
      if (revoked.length > 0) {
        problems.push(`${item.rid}@${item.serial} holds ${revoked}`);
      }
    }
    return problems;
  }

  return {
    live,
    calls,
    failing,
    held,
    load,
    registry,
    declare,
    mismatches,
    revokedHeld,
    revokedReachable,
  };
}

/**
 * Deploys the old code, then the next code with `failure` injected. Returns
 * the world, the runtime and the error of the second deploy.
 */
export async function deployScenario(
  scenario: Scenario,
  failure?: { op: Op; rid: string },
) {
  const world = defineWorld(scenario.types);
  const runtime = createRuntime({ registry: world.registry });
  const paths = Object.fromEntries(scenario.forced.map((id) => [id, "/new/"]));
  await runtime.deploy("old", world.declare(scenario.old, {}));
  expect(world.mismatches(scenario.old, {})).toEqual([]);
  world.calls.length = 0;
  if (failure) world.failing.add(`${failure.op} ${failure.rid}`);
  const next = () => world.declare(scenario.next, paths);
  const error = await runtime
    .deploy("next", next())
    .then(() => undefined)
    .catch((error: unknown) => error);
  return { world, runtime, paths, next, error };
}

export const k = (id: string): Dep => ({ id, key: true });
export const n = (id: string): Dep => ({ id, key: false });
