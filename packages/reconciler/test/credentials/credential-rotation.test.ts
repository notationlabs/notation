/**
 * Credential rotation in the apply graph: the `obtain` node of a producer
 * for each consumer, and the `refresh` nodes that update the consumers that
 * took an older value. A rotate revokes the value before it, and a scenario
 * fails when a secret stores a value that is not live.
 */
import * as v from "valibot";
import {
  ResourceNotFoundError,
  resource,
  type BaseResource,
} from "../helpers/resources";
import { clearSecretValues } from "@notation/utils";
import { beforeEach, describe, expect, it } from "vitest";
import { clearHeldCredentials } from "../../src/credentials";
import { ResourcesFailedError } from "../../src/durable/graph";
import { createPlan } from "../../src/planner";
import { createRuntime } from "../helpers/in-memory-runtime";

type Credential = "Value" | "Other" | "Key";

/** The state of the fake provider, which lasts across deploys. */
type Live = {
  /** The live value of each credential of the token. */
  values: Map<Credential, string>;
  secrets: Map<string, string>;
  /** The values in the `keys` param of each secret. */
  keys: Map<string, string[]>;
  /**
   * The revision of each secret, which each create and update moves on,
   * except an update of a secret in `frozen`.
   */
  revisions: Map<string, number>;
  frozen: Set<string>;
  /** The secret that each binding uses. */
  bindings: Map<string, string>;
  /** The revision of the secret that each reader last received. */
  readers: Map<string, string>;
  calls: string[];
  /** The secrets whose create or update fails. */
  failing: Set<string>;
  /** The secrets whose value the remote lost. */
  lost: Set<string>;
  rotating: number;
  /** Set when two rotations ran at once. */
  overlapped: boolean;
};

function createLive(): Live {
  return {
    values: new Map(),
    secrets: new Map(),
    keys: new Map(),
    revisions: new Map(),
    frozen: new Set(),
    bindings: new Map(),
    readers: new Map(),
    calls: [],
    failing: new Set(),
    lost: new Set(),
    rotating: 0,
    overlapped: false,
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 2));

function define(live: Live) {
  let issued = 0;
  const issue = (name: Credential) => {
    issued += 1;
    const value = `${name}-${issued}`;
    live.values.set(name, value);
    return value;
  };
  const rotate = (name: Credential) => async () => {
    live.rotating += 1;
    if (live.rotating > 1) live.overlapped = true;
    await tick();
    live.rotating -= 1;
    live.calls.push(`rotate ${name}`);
    return issue(name);
  };
  const Token = resource<any>({
    type: "test/graph/Token",
    deletes: false,
    provider: "test",
  })
    .defineSchema({
      scope: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: v.string(),
      },
      id: {
        propertyType: "computed",
        presence: "required",
        primaryKey: true,
        value: v.string(),
      },
      Value: { propertyType: "credential", value: v.string() },
      Other: { propertyType: "credential", value: v.string() },
    } as any)
    .defineOperations({
      create: async () => {
        live.calls.push("create token");
        return { id: "t", Value: issue("Value"), Other: issue("Other") };
      },
      rotate: { Value: rotate("Value"), Other: rotate("Other") },
      delete: async () => {
        live.calls.push("delete token");
      },
    } as any);

  const secretSchema = (immutableValue: boolean) =>
    ({
      name: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      Value: {
        propertyType: "param",
        presence: "required",
        sensitive: true,
        ...(immutableValue ? { immutable: true } : {}),
        value: v.string(),
      },
      label: { propertyType: "param", presence: "optional", value: v.string() },
      links: {
        propertyType: "param",
        presence: "optional",
        value: v.array(v.string()),
        collect: (items: string[][]) => items.flat(),
      },
      keys: {
        propertyType: "param",
        presence: "optional",
        sensitive: true,
        value: v.array(v.string()),
        collect: (items: string[][]) => items.flat(),
      },
      revision: {
        propertyType: "computed",
        presence: "optional",
        value: v.string(),
      },
    }) as any;
  const secretOperations = {
    create: async (params: any) => {
      await tick();
      live.calls.push(`create ${params.name}`);
      if (live.failing.has(params.name)) {
        throw new Error(`refused ${params.name}`);
      }
      live.secrets.set(params.name, params.Value);
      if (params.keys) live.keys.set(params.name, params.keys);
      live.revisions.set(params.name, 1);
    },
    // Returns the marker in params for a value the remote has, and an empty
    // string for one it lost.
    read: async (key: any, _context: unknown, params: any) => {
      if (!live.secrets.has(key.name)) {
        throw new ResourceNotFoundError(key.name);
      }
      return {
        name: key.name,
        ...(params
          ? { Value: live.lost.has(key.name) ? "" : params.Value }
          : {}),
        revision: String(live.revisions.get(key.name)),
      };
    },
    update: async (key: any, patch: any) => {
      await tick();
      live.calls.push(`update ${key.name}`);
      if (live.failing.has(key.name)) throw new Error(`refused ${key.name}`);
      if (patch.Value !== undefined) {
        live.secrets.set(key.name, patch.Value);
        live.lost.delete(key.name);
      }
      if (patch.keys !== undefined) live.keys.set(key.name, patch.keys);
      if (live.frozen.has(key.name)) return;
      live.revisions.set(key.name, live.revisions.get(key.name)! + 1);
    },
    delete: async (key: any) => {
      const user = [...live.bindings].find(([, name]) => name === key.name);
      if (user) throw new Error(`${key.name} is in use by ${user[0]}`);
      live.calls.push(`delete ${key.name}`);
      live.secrets.delete(key.name);
    },
  };
  const Secret = resource<any>({
    type: "test/graph/Secret",
    deletes: false,
    provider: "test",
  })
    .defineSchema(secretSchema(false))
    .defineOperations(secretOperations);
  // A secret that also takes the revision of another secret, in a param
  // that forces a replace.
  const Watcher = resource<any>({
    type: "test/graph/Watcher",
    deletes: false,
    provider: "test",
  })
    .defineSchema({
      ...secretSchema(false),
      seen: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: v.string(),
      },
    })
    .defineOperations(secretOperations);
  // Secrets that create takes over when they exist.
  const foundOperations = {
    ...secretOperations,
    find: async (params: any): Promise<any> => {
      if (!live.secrets.has(params.name)) {
        throw new ResourceNotFoundError(params.name);
      }
      return { name: params.name };
    },
  };
  const Found = resource<any>({
    type: "test/graph/Found",
    deletes: false,
    provider: "test",
  })
    .defineSchema(secretSchema(false))
    .defineOperations(foundOperations);
  const PinnedFound = resource<any>({
    type: "test/graph/PinnedFound",
    deletes: false,
    provider: "test",
  })
    .defineSchema(secretSchema(true))
    .defineOperations(foundOperations);

  // A binding blocks the delete of the secret it uses.
  const Binding = resource<any>({
    type: "test/graph/Binding",
    deletes: false,
    provider: "test",
    blocksDeleteOf: ["test/graph/Secret", "test/graph/Watcher"],
  })
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      secret: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: v.string(),
      },
    } as any)
    .defineOperations({
      create: async (params: any) => {
        if (!live.secrets.has(params.secret)) {
          throw new Error(`${params.secret} does not exist`);
        }
        live.calls.push(`create ${params.name}`);
        live.bindings.set(params.name, params.secret);
      },
      delete: async (key: any) => {
        live.calls.push(`delete ${key.name}`);
        live.bindings.delete(key.name);
      },
    });

  // A reader takes an output of another resource, and its own output `tag`
  // has what it took.
  const readerSchema = {
    name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.string(),
    },
    seen: { propertyType: "param", presence: "required", value: v.string() },
    links: {
      propertyType: "param",
      presence: "optional",
      value: v.array(v.string()),
      collect: (items: string[][]) => items.flat(),
    },
    tag: { propertyType: "computed", presence: "optional", value: v.string() },
  } as const;
  const readerOperations = {
    create: async (params: any) => {
      live.calls.push(`create ${params.name}`);
      live.readers.set(params.name, params.seen);
    },
    read: async (key: any) => {
      if (!live.readers.has(key.name)) {
        throw new ResourceNotFoundError(key.name);
      }
      return { name: key.name, tag: `tag-${live.readers.get(key.name)}` };
    },
    update: async (key: any, _patch: any, params: any) => {
      live.calls.push(`update ${key.name}`);
      live.readers.set(key.name, params.seen);
    },
    delete: async (key: any) => {
      live.calls.push(`delete ${key.name}`);
      live.readers.delete(key.name);
    },
  };
  const Reader = resource<any>({
    type: "test/graph/Reader",
    deletes: false,
    provider: "test",
  })
    .defineSchema(readerSchema as any)
    .defineOperations(readerOperations as any);
  // A reader that only a replace changes, like a key in a KV namespace that
  // is named after an output. Another reader can block its delete.
  const Entry = resource<any>({
    type: "test/graph/Entry",
    deletes: false,
    provider: "test",
    replaceCreatesFirst: true,
  })
    .defineSchema({
      ...readerSchema,
      seen: { ...readerSchema.seen, immutable: true },
      Value: {
        propertyType: "param",
        presence: "optional",
        sensitive: true,
        value: v.string(),
      },
    } as any)
    .defineOperations({
      ...readerOperations,
      create: async (params: any) => {
        if (live.readers.has(params.name)) {
          throw new Error(`${params.name} exists`);
        }
        await readerOperations.create(params);
        if (params.Value) live.secrets.set(params.name, params.Value);
      },
      update: async (key: any, patch: any) => {
        live.calls.push(`update ${key.name}`);
        if (patch.Value) live.secrets.set(key.name, patch.Value);
      },
      delete: async (key: any) => {
        await readerOperations.delete(key);
        live.secrets.delete(key.name);
      },
    } as any);
  // A reader that only a replace changes, and that is deleted first.
  const Pinned = resource<any>({
    type: "test/graph/Pinned",
    deletes: false,
    provider: "test",
    blocksDeleteOf: ["test/graph/Pinned"],
  })
    .defineSchema({
      ...readerSchema,
      seen: { ...readerSchema.seen, immutable: true },
    } as any)
    .defineOperations(readerOperations as any);

  // A reader that only a replace changes, and whose delete takes the
  // resources that depend on it, so a late replace would delete them too.
  const Owner = resource<any>({
    type: "test/graph/Owner",
    deletes: false,
    provider: "test",
    deleteTakesDependents: true,
  })
    .defineSchema({
      ...readerSchema,
      seen: { ...readerSchema.seen, immutable: true },
    } as any)
    .defineOperations(readerOperations as any);
  // A reader that only a replace changes, and that issues a key of its own.
  const Issuer = resource<any>({
    type: "test/graph/Issuer",
    deletes: false,
    provider: "test",
  })
    .defineSchema({
      ...readerSchema,
      seen: { ...readerSchema.seen, immutable: true },
      Key: { propertyType: "credential", value: v.string() },
    } as any)
    .defineOperations({
      ...readerOperations,
      create: async (params: any) => {
        await readerOperations.create(params);
        return { Key: issue("Key") };
      },
      rotate: { Key: rotate("Key") },
    } as any);

  // A secret that is also a producer, and issues a key of its own.
  const Relay = resource<any>({
    type: "test/graph/Relay",
    deletes: false,
    provider: "test",
  })
    .defineSchema({
      ...secretSchema(false),
      Key: { propertyType: "credential", value: v.string() },
    })
    .defineOperations({
      ...secretOperations,
      create: async (params: any) => {
        await secretOperations.create(params);
        return { Key: issue("Key") };
      },
      rotate: { Key: rotate("Key") },
    } as any);

  return {
    Token,
    Secret,
    Watcher,
    Found,
    PinnedFound,
    Binding,
    Reader,
    Entry,
    Pinned,
    Owner,
    Issuer,
    Relay,
  };
}

type Types = ReturnType<typeof define>;

type SecretSpec = {
  id: string;
  name?: string;
  credential?: Credential;
  label?: string;
  /** Whether Value forces a replace. Only with `found`. */
  pinned?: boolean;
  /** Whether create takes the secret over when it exists. */
  found?: boolean;
};

function declare(types: Types, secrets: SecretSpec[]) {
  const token = new types.Token("token", { config: { scope: "read" } });
  const declared = secrets.map(
    ({ id, name = id, credential = "Value", label, pinned, found }) =>
      new (found ? (pinned ? types.PinnedFound : types.Found) : types.Secret)(
        `secret:${id}`,
        {
          config: {
            name,
            Value: (token.credentials as any)[credential],
            ...(label ? { label } : {}),
          },
        },
      ),
  );
  return { token, secrets: declared, all: [token, ...declared] };
}

/**
 * Lists the secrets in `expected` that are missing, or that store a value
 * other than the live value of the credential they take.
 */
function stale(live: Live, expected: Record<string, Credential>): string[] {
  return Object.entries(expected)
    .filter(([name, credential]) => {
      const held = live.secrets.get(name);
      return held === undefined || held !== live.values.get(credential);
    })
    .map(
      (name) =>
        `${name[0]}=${live.secrets.get(name[0])}, live ${live.values.get(name[1])}`,
    );
}

const count = (live: Live, call: string) =>
  live.calls.filter((made) => made === call).length;

beforeEach(() => {
  clearHeldCredentials();
  clearSecretValues();
});

describe("the obtain nodes of a producer", () => {
  it("rotate two credentials of the same producer one at a time", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    await runtime.deploy(
      "first",
      declare(types, [{ id: "a" }, { id: "b", credential: "Other" }]).all,
    );

    // Both secrets are renamed, so both are replaced, and each needs a value
    // that a new process does not have in memory.
    await runtime.nextProcess(
      "second",
      declare(types, [
        { id: "a", name: "a2" },
        { id: "b", name: "b2", credential: "Other" },
      ]).all,
    );

    expect(live.overlapped).toBe(false);
    expect(count(live, "rotate Value")).toBe(1);
    expect(count(live, "rotate Other")).toBe(1);
    expect(stale(live, { a2: "Value", b2: "Other" })).toEqual([]);
    runtime.close();
  });

  it("rotate once for two consumers that are replaced, and refresh the one that is not", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    await runtime.deploy(
      "first",
      declare(types, [{ id: "a" }, { id: "b" }, { id: "c" }]).all,
    );

    await runtime.nextProcess(
      "second",
      declare(types, [
        { id: "a", name: "a2" },
        { id: "b", name: "b2" },
        { id: "c" },
      ]).all,
    );

    expect(count(live, "rotate Value")).toBe(1);
    expect(stale(live, { a2: "Value", b2: "Value", c: "Value" })).toEqual([]);
    runtime.close();
  });

  it("rotate nothing after an earlier consumer failed, and leave a consumer that needs a rotation blocked", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    await runtime.deploy(
      "first",
      declare(types, [{ id: "a" }, { id: "b" }, { id: "c" }]).all,
    );
    live.failing.add("a");
    live.calls.length = 0;
    const next = () =>
      declare(types, [
        { id: "a", label: "x" },
        { id: "b", name: "b2" },
        { id: "c", label: "y" },
      ]).all;

    const error = await runtime.nextProcess("second", next()).then(
      () => undefined,
      (error: Error) => error,
    );

    expect(error?.message).toContain("secret:a: refused a");
    expect(error?.message).toContain("secret:b (after secret:a)");
    // `c` needs no new value, so it is updated as usual.
    expect(live.calls.sort()).toEqual(["update a", "update c"]);
    // `a` still stores a live value.
    expect(stale(live, { a: "Value", b: "Value", c: "Value" })).toEqual([]);

    live.failing.clear();
    await runtime.nextProcess("third", next());
    expect(stale(live, { a: "Value", b2: "Value", c: "Value" })).toEqual([]);
    expect(live.secrets.has("b")).toBe(false);
    runtime.close();
  });
});

describe("the refresh nodes of a consumer", () => {
  it("updates, in a redelivery, a consumer whose update came from the journal", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime({
      crashAfterStep: "notation:deploy:secret%3Aa:update:remote:attempt:0",
    });
    await runtime.deploy("first", declare(types, [{ id: "a" }]).all);
    // `b` and `c` are added, so the token gets a new value, which `a` is
    // updated with.
    const declared = () =>
      declare(types, [{ id: "a" }, { id: "b" }, { id: "c" }]).all;
    await expect(runtime.nextProcess("second", declared())).rejects.toThrow(
      "simulated process crash",
    );

    await runtime.abandon("second");
    await runtime.nextProcess("second", declared());

    expect(stale(live, { a: "Value", b: "Value", c: "Value" })).toEqual([]);
    live.calls.length = 0;
    await runtime.nextProcess("third", declared());
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  // The refresh nodes after `c`'s turn run at the same time as `c`'s
  // replace, so the crash in `a`'s refresh stops the process while the create
  // of `c2` is in flight. The provider stores `c2` with the rotated value, and
  // its effect stays pending. The redelivery holds no value, so it rotates
  // again. The create's effect has the first delivery's versions in its input,
  // so it continues: its lookup finds `c2`, and records the version that the
  // first delivery sent. A refresh then updates `c2` with the new value. The
  // refresh of `b` for the first rotation also runs, before the one for the
  // second, so `b` is updated twice.
  it("converges in the redelivery after a crash in the middle of a refresh, while the create of the turn's consumer is in flight", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime({
      crashAfterStep:
        /^notation:deploy:secret%3Aa:refresh:.*:update:remote:attempt:0$/,
    });
    await runtime.deploy(
      "first",
      declare(types, [{ id: "a" }, { id: "b" }, { id: "c" }]).all,
    );
    const declared = () =>
      declare(types, [{ id: "a" }, { id: "b" }, { id: "c", name: "c2" }]).all;
    await expect(runtime.nextProcess("second", declared())).rejects.toThrow(
      "simulated process crash",
    );
    expect(live.secrets.get("c2")).toBe(live.values.get("Value"));

    await runtime.abandon("second");
    live.calls.length = 0;
    await runtime.nextProcess("second", declared());
    expect(live.calls[0]).toBe("rotate Value");
    expect(live.calls.slice(1).sort()).toEqual([
      "update a",
      "update b",
      "update b",
      "update c2",
    ]);
    expect(stale(live, { a: "Value", b: "Value", c2: "Value" })).toEqual([]);

    live.calls.length = 0;
    await runtime.nextProcess("third", declared());
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  it("updates, in a redelivery, a replacement whose create came from the journal", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime({
      crashAfterStep:
        /^notation:deploy:secret%3Ac:replace:create:.*remote:effect:0$/,
    });
    await runtime.deploy(
      "first",
      declare(types, [{ id: "a" }, { id: "b" }, { id: "c" }]).all,
    );
    const declared = () =>
      declare(types, [{ id: "a" }, { id: "b" }, { id: "c", name: "c2" }]).all;
    await expect(runtime.nextProcess("second", declared())).rejects.toThrow(
      "simulated process crash",
    );

    await runtime.abandon("second");
    await runtime.nextProcess("second", declared());

    expect(stale(live, { a: "Value", b: "Value", c2: "Value" })).toEqual([]);
    live.calls.length = 0;
    await runtime.nextProcess("third", declared());
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  // The operation of `c` is not in the journal, so it sends the version
  // that the redelivery's `obtain` nodes produce. This version differs from
  // the one that `a` sent in the first delivery.
  it("updates, in a redelivery, a replacement whose create came from the journal, before a later consumer's first operation", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime({
      crashAfterStep:
        /^notation:deploy:secret%3Aa:replace:create:.*remote:effect:0$/,
    });
    await runtime.deploy(
      "first",
      declare(types, [{ id: "a" }, { id: "b" }, { id: "c" }]).all,
    );
    const declared = () =>
      declare(types, [
        { id: "a", name: "a2" },
        { id: "b" },
        { id: "c", name: "c2" },
      ]).all;
    await expect(runtime.nextProcess("second", declared())).rejects.toThrow(
      "simulated process crash",
    );
    expect(live.secrets.has("c2")).toBe(false);

    await runtime.abandon("second");
    await runtime.nextProcess("second", declared());

    expect(count(live, "rotate Value")).toBe(2);
    expect(count(live, "create c2")).toBe(1);
    expect(stale(live, { a2: "Value", b: "Value", c2: "Value" })).toEqual([]);
    live.calls.length = 0;
    await runtime.nextProcess("third", declared());
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  it("update the consumers, in a redelivery, after the obtain node of a consumer rotates again before its first operation", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime({
      crashAfterStep: /^notation:deploy:token:obtain:secret%3Ac:.*:rotate$/,
    });
    await runtime.deploy(
      "first",
      declare(types, [{ id: "a" }, { id: "b" }, { id: "c" }]).all,
    );
    const declared = () =>
      declare(types, [{ id: "a" }, { id: "b" }, { id: "c", name: "c2" }]).all;
    await expect(runtime.nextProcess("second", declared())).rejects.toThrow(
      "simulated process crash",
    );
    expect(live.secrets.has("c2")).toBe(false);

    await runtime.abandon("second");
    await runtime.nextProcess("second", declared());

    expect(count(live, "rotate Value")).toBe(2);
    expect(count(live, "create c2")).toBe(1);
    expect(stale(live, { a: "Value", b: "Value", c2: "Value" })).toEqual([]);
    live.calls.length = 0;
    await runtime.nextProcess("third", declared());
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  it("update the consumers before a drift update that receives a value the remote lost", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime({ driftDetection: true });
    await runtime.deploy(
      "first",
      declare(types, [{ id: "a" }, { id: "b" }]).all,
    );
    live.lost.add("b");
    live.calls.length = 0;

    await runtime.nextProcess(
      "second",
      declare(types, [{ id: "a" }, { id: "b" }]).all,
    );

    expect(count(live, "rotate Value")).toBe(1);
    expect(stale(live, { a: "Value", b: "Value" })).toEqual([]);
    runtime.close();
  });

  // A credential cannot be in a param that forces a replace, so a refresh
  // replaces only because of another param. Here `w` reads the revision of
  // `a`, which the refresh of `a` moves on. `b` depends on `w`, so `w` is
  // refreshed after the `obtain` node of `b`'s turn, when `b` is renamed.
  const watched = (
    types: Types,
    b: string,
    { bound = false, w = "w", reads = true } = {},
  ) => {
    const { token, all, secrets } = declare(types, [
      { id: "a" },
      { id: "b", name: b },
    ]);
    const watcher = new types.Watcher("w", {
      config: {
        name: w,
        Value: (token.credentials as any).Value,
        seen: reads ? secrets[0]!.outputRef("revision") : "fixed",
      },
    });
    secrets[1]!.dependOn(watcher);
    const binding = new types.Binding("binding", {
      config: { name: "binding", secret: watcher.outputRef("name") },
    });
    return [...all, watcher, ...(bound ? [binding] : [])];
  };

  it("replaces a consumer when an output it reads in a param that forces a replace moved on in an earlier refresh", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    await runtime.deploy("first", watched(types, "b"));
    live.calls.length = 0;

    await runtime.nextProcess("second", watched(types, "b2"));

    expect(live.calls.indexOf("update a")).toBeLessThan(
      live.calls.indexOf("delete w"),
    );
    expect(runtime.dump()).toMatch(
      /notation:deploy:w:refresh:[^"]*:replace:delete:/,
    );
    expect(count(live, "create w")).toBe(1);
    const record = await runtime.state.get("w");
    expect(record!.params.seen).toBe(String(live.revisions.get("a")));
    expect(stale(live, { a: "Value", b2: "Value", w: "Value" })).toEqual([]);
    runtime.close();
  });

  // The refresh cannot first delete the records that block the delete,
  // because only the consumer's own `decide` node has delete nodes for them.
  it("fails a replace that records block, and the next deploy replaces the consumer", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    await runtime.deploy("first", watched(types, "b", { bound: true }));
    live.calls.length = 0;

    await expect(
      runtime.nextProcess("second", watched(types, "b2", { bound: true })),
    ).rejects.toThrow(
      "Cannot replace w in this deploy: its param seen, which takes the revision of secret:a, changed after deploy applied w, when deploy rotated a credential for the change to secret:b, and binding blocks its delete, as w is replaced by deleting it first. Deploy can delete those records first only before it applies w. The next deploy decides the replace before it applies w, so it deletes binding first. Deploy again now. Stop if that deploy fails with an error that names w's own change: deploying again won't help then, and that error says what to change. Until a deploy succeeds, w and the resources that this failure leaves as they are keep their credential values, which can include a value that a rotation in this deploy revoked.",
    );
    expect(live.calls).toEqual([
      "rotate Value",
      "delete b",
      "update a",
      "create b2",
    ]);
    expect(stale(live, { a: "Value", b2: "Value" })).toEqual([]);

    live.calls.length = 0;
    await runtime.nextProcess("third", watched(types, "b2", { bound: true }));
    expect(live.calls.indexOf("delete binding")).toBeLessThan(
      live.calls.indexOf("delete w"),
    );
    expect(stale(live, { a: "Value", b2: "Value", w: "Value" })).toEqual([]);
    runtime.close();
  });

  // Renaming `w` replaces it in its decide node, and the replacement needs
  // the token's value, so the `obtain` node of w's own turn rotates it. The
  // refresh of `a` after that turn moves the revision that `w` has just
  // taken, and the repair of `w` decides another replace, which the binding
  // blocks. Each fresh deploy does the same, as its replace of `w` rotates
  // again. `other` is unrelated, and its update goes through each time.
  const renamed = (types: Types, value: string, options = {}) => {
    const other = new types.Reader("other", {
      config: { name: "other", seen: value },
    });
    return [
      ...watched(types, "b", { bound: true, w: "w2", ...options }),
      other,
    ];
  };
  const revision = (live: Live) => String(live.revisions.get("a"));
  const selfTriggered =
    "Cannot replace w in this deploy: its param seen, which takes the revision of secret:a, changed after deploy applied w, when deploy rotated a credential for w's own change, and binding blocks its delete, as w is replaced by deleting it first. Deploy can delete those records first only before it applies w. Each deploy that changes w rotates that credential again, which can change the revision of secret:a again, so deploying again will likely fail in the same way. Change the code so that w takes the revision of secret:a in a param that an update can change, or no longer uses the revision of secret:a. If the provider stops changing the revision of secret:a when it updates the resource, the next deploy can replace w, but if it fails with this cause again, it will keep failing until the code changes. Until a deploy succeeds, w and the resources that this failure leaves as they are keep their credential values, which can include a value that a rotation in this deploy revoked.";

  async function failsSelfTriggered(
    runtime: ReturnType<typeof createRuntime>,
    live: Live,
    name: string,
    code: BaseResource[],
  ) {
    live.calls.length = 0;
    const error = await runtime.nextProcess(name, code).then(
      () => undefined,
      (error: unknown) => error as InstanceType<typeof ResourcesFailedError>,
    );
    expect(error?.message).toContain(`  w: ${selfTriggered}`);
    expect(error?.failed.map(({ resourceId }) => resourceId)).toEqual(["w"]);
    expect(error?.blocked.map(({ resourceId }) => resourceId)).toEqual([
      "binding",
      "secret:b",
    ]);
    expect(stale(live, { a: "Value", b: "Value", w2: "Value" })).toEqual([]);
    return live.calls.filter((call) => call !== "update other");
  }

  it("fails a replace whose own rotation changes what it reads, in each fresh deploy, until the code changes", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    await runtime.deploy("first", renamed(types, "x", { w: "w" }));

    const second = await failsSelfTriggered(
      runtime,
      live,
      "second",
      renamed(types, "y"),
    );
    expect(second).toEqual([
      "rotate Value",
      "delete binding",
      "delete w",
      "update a",
      "create w2",
      "create binding",
      "update b",
    ]);
    expect(live.calls).toContain("update other");
    expect(live.readers.get("other")).toBe("y");
    for (const name of ["third", "fourth"]) {
      const before = revision(live);
      const calls = await failsSelfTriggered(
        runtime,
        live,
        name,
        renamed(types, name),
      );
      expect(calls).toEqual(second.map((call) => call.replace(/ w$/, " w2")));
      expect(live.readers.get("other")).toBe(name);
      expect(revision(live)).toBe(String(Number(before) + 1));
    }

    // As the error says: `w` no longer reads the revision.
    await runtime.nextProcess(
      "fifth",
      renamed(types, "fourth", { reads: false }),
    );
    live.calls.length = 0;
    await runtime.nextProcess(
      "sixth",
      renamed(types, "fourth", { reads: false }),
    );
    expect(live.calls).toEqual([]);
    expect(stale(live, { a: "Value", b: "Value", w2: "Value" })).toEqual([]);
    runtime.close();
  });

  it("replaces it on the next deploy when the provider stops moving the output it reads", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    await runtime.deploy("first", renamed(types, "x", { w: "w" }));
    await failsSelfTriggered(runtime, live, "second", renamed(types, "x"));
    live.frozen.add("a");
    live.calls.length = 0;

    await runtime.nextProcess("third", renamed(types, "x"));

    expect(live.calls).toEqual([
      "rotate Value",
      "delete binding",
      "delete w2",
      "update a",
      "create w2",
      "create binding",
      "update b",
    ]);
    expect((await runtime.state.get("w"))!.params.seen).toBe(revision(live));
    live.calls.length = 0;
    await runtime.nextProcess("fourth", renamed(types, "x"));
    expect(live.calls).toEqual([]);
    runtime.close();
  });
});

describe("a consumer replaced through a cascade", () => {
  const declared = (types: Types, b: string, labelA?: string) => {
    const { all, secrets } = declare(types, [
      { id: "a", ...(labelA ? { label: labelA } : {}) },
      { id: "b", name: b },
    ]);
    const binding = new types.Binding("binding", {
      config: { name: "binding", secret: secrets[1]!.outputRef("name") },
    });
    return [...all, binding];
  };

  it("deletes the records that block its delete after its value is obtained", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    await runtime.deploy("first", declared(types, "b"));
    live.calls.length = 0;

    await runtime.nextProcess("second", declared(types, "b2"));

    expect(live.calls[0]).toBe("rotate Value");
    expect(live.calls.indexOf("delete binding")).toBeLessThan(
      live.calls.indexOf("delete b"),
    );
    expect(live.bindings.get("binding")).toBe("b2");
    expect(stale(live, { a: "Value", b2: "Value" })).toEqual([]);
    runtime.close();
  });

  it("deletes nothing when an earlier consumer failed and it needs a rotation", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    await runtime.deploy("first", declared(types, "b"));
    live.failing.add("a");
    live.calls.length = 0;

    await expect(
      runtime.nextProcess("second", declared(types, "b2", "x")),
    ).rejects.toThrow("secret:b (after secret:a)");

    expect(live.calls).toEqual(["update a"]);
    expect(live.bindings.get("binding")).toBe("b");

    live.failing.clear();
    await runtime.nextProcess("third", declared(types, "b2", "x"));
    expect(live.bindings.get("binding")).toBe("b2");
    expect(stale(live, { a: "Value", b2: "Value" })).toEqual([]);
    runtime.close();
  });
});

describe("a cycle whose members take a credential", () => {
  // `m` depends on `p`, and `p` takes a contribution that reads `m`'s name,
  // so the two form a cycle whose placeholder is `p`. Both take the token's
  // `Value`. With `keys`, the contribution also gives `p` that credential of
  // the token, which `p` then takes only through the contribution. `c` is
  // outside the cycle and takes `cTakes`.
  const declared = (
    types: Types,
    {
      m = "m",
      c = "c",
      keys,
      cTakes = "Value",
    }: { m?: string; c?: string; keys?: Credential; cTakes?: Credential } = {},
  ) => {
    const { token, all, secrets } = declare(types, [
      { id: "p" },
      { id: "m", name: m },
      { id: "c", name: c, credential: cTakes },
    ]);
    const [p, member] = secrets;
    member!.dependOn(p!);
    p!.contribute({
      links: [member!.outputRef("name")],
      ...(keys ? { keys: [(token.credentials as any)[keys]] } : {}),
    } as any);
    return all;
  };

  it("refreshes the placeholder after its full node, when a later consumer rotates", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    await runtime.deploy("first", declared(types));

    await runtime.nextProcess("second", declared(types, { c: "c2" }));

    expect(count(live, "rotate Value")).toBe(1);
    expect(stale(live, { p: "Value", m: "Value", c2: "Value" })).toEqual([]);
    live.calls.length = 0;
    await runtime.nextProcess("third", declared(types, { c: "c2" }));
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  it("rotates for a member after the placeholder, and updates the placeholder", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    await runtime.deploy("first", declared(types));

    await runtime.nextProcess("second", declared(types, { m: "m2" }));

    expect(count(live, "rotate Value")).toBe(1);
    expect(stale(live, { p: "Value", m2: "Value", c: "Value" })).toEqual([]);
    live.calls.length = 0;
    await runtime.nextProcess("third", declared(types, { m: "m2" }));
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  it("mints a credential that the placeholder now takes only through a contribution, in the token's own node", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    await runtime.deploy("first", declared(types, { cTakes: "Other" }));
    live.calls.length = 0;

    const next = () => declared(types, { keys: "Other", cTakes: "Other" });
    await runtime.nextProcess("second", next());

    expect(count(live, "rotate Other")).toBe(1);
    expect(live.keys.get("p")).toEqual([live.values.get("Other")]);
    expect(stale(live, { p: "Value", m: "Value", c: "Other" })).toEqual([]);
    live.calls.length = 0;
    await runtime.nextProcess("third", next());
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  // The token's own node mints the value before the crash. The redelivery
  // takes its version from the journal, without the value, and only the
  // full node of `p` receives it.
  it("rotates, in a redelivery, for a credential that the placeholder takes only through a contribution", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime({
      crashAfterStep: "notation:deploy:token:credential:Other:rotate",
    });
    await runtime.deploy("first", declared(types));
    const next = () => declared(types, { keys: "Other" });
    await expect(runtime.nextProcess("second", next())).rejects.toThrow(
      "simulated process crash",
    );

    await runtime.abandon("second");
    await runtime.nextProcess("second", next());

    expect(count(live, "rotate Other")).toBe(2);
    expect(live.keys.get("p")).toEqual([live.values.get("Other")]);
    expect(stale(live, { p: "Value", m: "Value", c: "Value" })).toEqual([]);
    live.calls.length = 0;
    await runtime.nextProcess("third", next());
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  it("rotates for a drift update of the placeholder that receives a value the remote lost, and updates the other consumers", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime({ driftDetection: true });
    await runtime.deploy("first", declared(types));
    live.lost.add("p");
    live.calls.length = 0;

    await runtime.nextProcess("second", declared(types));

    expect(count(live, "rotate Value")).toBe(1);
    expect(live.lost.has("p")).toBe(false);
    expect(stale(live, { p: "Value", m: "Value", c: "Value" })).toEqual([]);
    live.calls.length = 0;
    await runtime.nextProcess("third", declared(types));
    expect(live.calls).toEqual([]);
    runtime.close();
  });
});

describe("a cycle whose placeholder takes a credential of a member", () => {
  // `token` depends on `p`, and `p` takes `token`'s `Other` through a
  // contribution, so the two form a cycle whose placeholder is `p`. `p`'s
  // `Value` comes from a token outside the cycle.
  const declared = (types: Types, { cycle = true } = {}) => {
    const outside = new types.Token("outside", { config: { scope: "read" } });
    const p = new types.Secret("secret:p", {
      config: { name: "p", Value: (outside.credentials as any).Value },
    });
    const token = new types.Token("token", { config: { scope: "read" } });
    token.dependOn(p);
    if (cycle) {
      p.contribute({ keys: [(token.credentials as any).Other] } as any);
    }
    return [outside, p, token];
  };

  it("rotates, in a redelivery, for the update of the placeholder", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime({
      crashAfterStep: "notation:deploy:token:credential:Other:rotate",
    });
    await runtime.deploy("first", declared(types, { cycle: false }));
    await expect(
      runtime.nextProcess("second", declared(types)),
    ).rejects.toThrow("simulated process crash");

    await runtime.abandon("second");
    await runtime.nextProcess("second", declared(types));

    expect(count(live, "rotate Other")).toBe(2);
    // The last value of `Other` that the fake issued is `token`'s.
    expect(live.keys.get("p")).toEqual([live.values.get("Other")]);
    live.calls.length = 0;
    await runtime.nextProcess("third", declared(types));
    expect(live.calls).toEqual([]);
    runtime.close();
  });
});

describe("a resource that reads an output of a consumer that is refreshed", () => {
  const revisionOf = (live: Live, name: string) =>
    String(live.revisions.get(name));

  // `a` is refreshed after the turn of `b`. Nothing orders `b` and the
  // resources that read `a`.
  const base = (types: Types, b: string) =>
    declare(types, [{ id: "a" }, { id: "b", name: b }]);

  it("has the output as it is after the refresh, also through another reader, and plan shows it", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    const next = (b: string) => {
      const { token, all, secrets } = base(types, b);
      const seen = secrets[0]!.outputRef("revision");
      const reader = new types.Reader("reader", {
        config: { name: "reader", seen },
      });
      const chained = new types.Reader("chained", {
        config: { name: "chained", seen: reader.outputRef("tag") },
      });
      const entry = new types.Entry("entry", {
        config: { name: seen, seen, Value: (token.credentials as any).Value },
      });
      // The refresh of `a` cannot come before the readers, as `b` needs them.
      secrets[1]!.dependOn(chained);
      return [...all, reader, chained, entry];
    };
    await runtime.deploy("first", next("b"));
    live.calls.length = 0;

    const plan = await createPlan({
      resources: next("b2"),
      state: runtime.state,
      driftDetection: false,
      app: "shop",
      stage: "prod",
    });
    await runtime.nextProcess("second", next("b2"));

    const shown = plan.nodes
      .filter(({ decision }) => decision !== "noop")
      .map(({ id, decision }) => `${decision} ${id}`);
    expect(shown.sort()).toEqual([
      "replace entry",
      "replace secret:b",
      "update chained",
      "update reader",
      "update secret:a",
    ]);
    expect([...live.calls].sort()).toEqual([
      "create 2",
      "create b2",
      "delete 1",
      "delete b",
      "rotate Value",
      "update a",
      "update chained",
      "update reader",
    ]);
    expect(Object.fromEntries(live.readers)).toEqual({
      reader: "2",
      chained: "tag-2",
      "2": "2",
    });
    expect(stale(live, { a: "Value", b2: "Value", "2": "Value" })).toEqual([]);
    live.calls.length = 0;
    await runtime.nextProcess("third", next("b2"));
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  it("fails when a resource blocks the delete of its late replace, finishes the rest, and is replaced by the next deploy", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    const next = (b: string) => {
      const { all, secrets } = base(types, b);
      const pinned = new types.Pinned("pinned", {
        config: { name: "pinned", seen: secrets[0]!.outputRef("revision") },
      });
      const user = new types.Pinned("user", {
        config: { name: "user", seen: pinned.outputRef("name") },
      });
      const other = new types.Reader("other", {
        config: { name: "other", seen: secrets[0]!.outputRef("revision") },
      });
      secrets[1]!.dependOn(pinned);
      return [...all, pinned, user, other];
    };
    await runtime.deploy("first", next("b"));

    await expect(runtime.nextProcess("second", next("b2"))).rejects.toThrow(
      "Cannot replace pinned in this deploy",
    );

    expect(live.readers.get("pinned")).toBe("1");
    expect(live.readers.get("other")).toBe(revisionOf(live, "a"));
    expect(stale(live, { a: "Value", b2: "Value" })).toEqual([]);
    await runtime.nextProcess("third", next("b2"));
    expect(live.readers.get("pinned")).toBe(revisionOf(live, "a"));
    live.calls.length = 0;
    await runtime.nextProcess("fourth", next("b2"));
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  // `p` is the placeholder of a cycle with `m`, which reads `a`. `p` takes
  // the output of `m` through a contribution.
  const cycle = (types: Types, b: string, pinned: boolean) => {
    const { all, secrets } = base(types, b);
    const seen = secrets[0]!.outputRef("revision");
    const p = new (pinned ? types.Pinned : types.Reader)("p", {
      config: { name: "p", seen: pinned ? seen : "fixed" },
    });
    const m = new types.Reader("m", { config: { name: "m", seen } });
    m.dependOn(p);
    p.contribute({ links: [m.outputRef("tag")] } as any);
    secrets[1]!.dependOn(p);
    return [...all, p, m];
  };

  it("has the new output in a cycle, as does the placeholder that takes an output of it", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    await runtime.deploy("first", cycle(types, "b", false));

    await runtime.nextProcess("second", cycle(types, "b2", false));

    const revision = revisionOf(live, "a");
    expect(live.readers.get("m")).toBe(revision);
    expect((await runtime.state.get("p"))!.params.links).toEqual([
      `tag-${revision}`,
    ]);
    live.calls.length = 0;
    await runtime.nextProcess("third", cycle(types, "b2", false));
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  it("fails when it is the placeholder of a cycle and needs a replace, and is replaced by the next deploy", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    await runtime.deploy("first", cycle(types, "b", true));

    await expect(
      runtime.nextProcess("second", cycle(types, "b2", true)),
    ).rejects.toThrow(
      "Cannot replace p in this deploy: its param seen, which takes the revision of secret:a, changed after deploy applied p, when deploy rotated a credential for the change to secret:b, and the other resources in its cycle already use it. The next deploy decides the replace before it applies p, so it replaces it before the other resources in its cycle use it.",
    );

    expect(live.readers.get("p")).toBe("1");
    await runtime.nextProcess("third", cycle(types, "b2", true));
    expect(live.readers.get("p")).toBe(revisionOf(live, "a"));
    live.calls.length = 0;
    await runtime.nextProcess("fourth", cycle(types, "b2", true));
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  // The repair of a resource that reads `a` decides a replace that it must
  // refuse. `b` depends on it, so it is applied before the refresh of `a`.
  const refused = (
    types: Types,
    b: string,
    make: (
      seen: unknown,
      token: InstanceType<Types["Token"]>,
    ) => [first: any, ...rest: any[]],
  ) => {
    const { token, all, secrets } = base(types, b);
    const [first, ...rest] = make(secrets[0]!.outputRef("revision"), token);
    secrets[1]!.dependOn(first);
    return [...all, first, ...rest];
  };
  const advice = (id: string) =>
    `Deploy again now. Stop if that deploy fails with an error that names ${id}'s own change: deploying again won't help then, and that error says what to change.`;

  it("fails when consumers already took the credentials of a resource that needs a replace, and the next deploy replaces it", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    const next = (b: string) =>
      refused(types, b, (seen) => {
        const issuer = new types.Issuer("issuer", {
          config: { name: "issuer", seen },
        });
        const consumer = new types.Secret("secret:c", {
          config: { name: "c", Value: (issuer.credentials as any).Key },
        });
        return [issuer, consumer];
      });
    await runtime.deploy("first", next("b"));
    live.calls.length = 0;

    const error = await runtime.nextProcess("second", next("b2")).then(
      () => undefined,
      (error: Error) => error,
    );
    expect(error?.message).toContain(
      "Cannot replace issuer in this deploy: its param seen, which takes the revision of secret:a, changed after deploy applied issuer, when deploy rotated a credential for the change to secret:b, and secret:c already took its credentials. The next deploy decides the replace before it applies issuer, so it replaces it before secret:c takes its credentials.",
    );
    expect(error?.message).toContain(advice("issuer"));
    expect(live.calls).not.toContain("delete issuer");
    expect(live.calls).not.toContain("rotate Key");
    expect(live.readers.get("issuer")).toBe("1");
    expect(stale(live, { a: "Value", b2: "Value", c: "Key" })).toEqual([]);

    await runtime.nextProcess("third", next("b2"));
    expect(live.readers.get("issuer")).toBe(revisionOf(live, "a"));
    expect(stale(live, { a: "Value", b2: "Value", c: "Key" })).toEqual([]);
    live.calls.length = 0;
    await runtime.nextProcess("fourth", next("b2"));
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  it("fails when the delete of its late replace would take its dependents with it, and the next deploy replaces it", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    const next = (b: string) =>
      refused(types, b, (seen) => {
        const owner = new types.Owner("owner", {
          config: { name: "owner", seen },
        });
        const child = new types.Reader("child", {
          config: { name: "child", seen: owner.outputRef("name") },
        });
        return [owner, child];
      });
    await runtime.deploy("first", next("b"));
    live.calls.length = 0;

    const error = await runtime.nextProcess("second", next("b2")).then(
      () => undefined,
      (error: Error) => error,
    );
    expect(error?.message).toContain(
      "Cannot replace owner in this deploy: its param seen, which takes the revision of secret:a, changed after deploy applied owner, when deploy rotated a credential for the change to secret:b, and its delete would take secret:b and child with it. The next deploy decides the replace before it applies owner, so it replaces it before it applies secret:b and child.",
    );
    expect(error?.message).toContain(advice("owner"));
    expect(live.calls).not.toContain("delete owner");
    expect(live.calls).not.toContain("delete child");
    expect(live.readers.get("owner")).toBe("1");
    expect(stale(live, { a: "Value", b2: "Value" })).toEqual([]);

    await runtime.nextProcess("third", next("b2"));
    expect(live.readers.get("owner")).toBe(revisionOf(live, "a"));
    live.calls.length = 0;
    await runtime.nextProcess("fourth", next("b2"));
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  // An update receives only the credentials whose version changed, and a
  // repair follows no rotation of `Other`, so only a replace can need it.
  // The entry is named after the revision, as its replace creates first.
  it("fails when its late replace needs a credential that deploy does not hold, and the next deploy replaces it", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    const next = (b: string) =>
      refused(types, b, (seen, token) => [
        new types.Entry("entry", {
          config: {
            name: seen,
            seen,
            Value: (token.credentials as any).Other,
          },
        }),
      ]);
    await runtime.deploy("first", next("b"));
    live.calls.length = 0;

    await expect(runtime.nextProcess("second", next("b2"))).rejects.toThrow(
      "Cannot replace entry in this deploy: its params name and seen, which take the revision of secret:a, changed after deploy applied entry, when deploy rotated a credential for the change to secret:b, and the replacement needs a credential whose value deploy does not have in memory. Deploy can't rotate the credential now, as that would revoke the value that the resources it applied before entry use. The next deploy decides the replace before it applies entry, so it obtains the credential before it applies entry.",
    );
    expect(live.calls).not.toContain("rotate Other");
    expect(live.calls).not.toContain("delete entry");
    expect([...live.readers.keys()]).toEqual(["1"]);
    expect(stale(live, { a: "Value", b2: "Value", 1: "Other" })).toEqual([]);

    await runtime.nextProcess("third", next("b2"));
    const revision = revisionOf(live, "a");
    expect([...live.readers.keys()]).toEqual([revision]);
    expect(
      stale(live, { a: "Value", b2: "Value", [revision]: "Other" }),
    ).toEqual([]);
    live.calls.length = 0;
    await runtime.nextProcess("fourth", next("b2"));
    expect(live.calls).toEqual([]);
    runtime.close();
  });

  const declared = (types: Types, b: string) => {
    const { all, secrets } = declare(types, [
      { id: "a" },
      { id: "b", name: b },
    ]);
    const reader = new types.Reader("reader", {
      config: { name: "reader", seen: secrets[0]!.outputRef("revision") },
    });
    return [...all, reader];
  };

  // As in "converges in the redelivery after a crash in the middle of a
  // refresh, …": the crash in `a`'s refresh stops the process while the
  // create of `b2` is in flight, and the redelivery continues that create.
  it("records the output it sent, also after a redelivery", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime({
      crashAfterStep:
        /^notation:deploy:secret%3Aa:refresh:.*:update:remote:attempt:0$/,
    });
    await runtime.deploy("first", declared(types, "b"));
    await expect(
      runtime.nextProcess("second", declared(types, "b2")),
    ).rejects.toThrow("simulated process crash");

    await runtime.abandon("second");
    live.calls.length = 0;
    await runtime.nextProcess("second", declared(types, "b2"));
    expect([...live.calls].sort()).toEqual([
      "rotate Value",
      "update a",
      "update b2",
      "update reader",
    ]);
    expect(live.readers.get("reader")).toBe(String(live.revisions.get("a")));
    const record = await runtime.state.get("reader");
    expect(record!.params.seen).toBe(live.readers.get("reader"));
    expect(stale(live, { a: "Value", b2: "Value" })).toEqual([]);

    live.calls.length = 0;
    await runtime.nextProcess("third", declared(types, "b2"));
    expect(live.calls).toEqual([]);
    runtime.close();
  });
});

// The read of a secret reports the marker of the params it received, so a
// takeover cannot tell which value the secret stores.
describe.each([false, true])(
  "a consumer that create takes over, with drift detection %s",
  (driftDetection) => {
    /** Puts a secret at the provider that notation has no record of. */
    const exists = (live: Live, name: string) => {
      live.secrets.set(name, "an-old-value");
      live.revisions.set(name, 1);
    };

    it("is updated with the value of its obtain node, as is the consumer before it", async () => {
      const live = createLive();
      const types = define(live);
      const runtime = createRuntime({ driftDetection });
      await runtime.deploy("first", declare(types, [{ id: "a" }]).all);
      exists(live, "b");
      exists(live, "c");
      const declared = () =>
        declare(types, [
          { id: "a" },
          { id: "b", found: true },
          { id: "c", found: true },
        ]).all;
      live.calls.length = 0;

      await runtime.nextProcess("second", declared());

      expect(count(live, "rotate Value")).toBe(1);
      expect(live.calls.filter((call) => call.startsWith("create"))).toEqual(
        [],
      );
      expect(stale(live, { a: "Value", b: "Value", c: "Value" })).toEqual([]);
      live.calls.length = 0;
      await runtime.nextProcess("third", declared());
      expect(live.calls).toEqual([]);
      runtime.close();
    });

    it("is updated in a redelivery after its update came from the journal", async () => {
      const live = createLive();
      const types = define(live);
      const runtime = createRuntime({
        driftDetection,
        crashAfterStep:
          /^notation:deploy:secret%3Ab:.*taken-over:update:remote:attempt:0$/,
      });
      await runtime.deploy("first", declare(types, [{ id: "a" }]).all);
      exists(live, "b");
      const declared = () =>
        declare(types, [{ id: "a" }, { id: "b", found: true }, { id: "c" }])
          .all;
      await expect(runtime.nextProcess("second", declared())).rejects.toThrow(
        "simulated process crash",
      );

      await runtime.abandon("second");
      await runtime.nextProcess("second", declared());

      expect(stale(live, { a: "Value", b: "Value", c: "Value" })).toEqual([]);
      live.calls.length = 0;
      await runtime.nextProcess("third", declared());
      expect(live.calls).toEqual([]);
      runtime.close();
    });

    // Plan and deploy refuse the param. See credentials.test.ts.
    it("fails before any call when only a replace changes its value", async () => {
      const live = createLive();
      const types = define(live);
      const runtime = createRuntime({ driftDetection });
      await runtime.deploy("first", declare(types, [{ id: "a" }]).all);
      exists(live, "b");
      live.calls.length = 0;

      await expect(
        runtime.nextProcess(
          "second",
          declare(types, [{ id: "a" }, { id: "b", found: true, pinned: true }])
            .all,
        ),
      ).rejects.toThrow(
        "secret:b cannot take the credential Value of token in Value",
      );

      expect(live.calls).toEqual([]);
      expect(await runtime.state.get("secret:b")).toBeUndefined();
      runtime.close();
    });
  },
);

describe("a producer that is also a consumer", () => {
  // `relay` takes the token's value and issues a key, which `k` takes. `s`
  // takes the token's value too, and `k` reads `s`, so the obtain node of
  // the relay for `k` comes after the relay's refresh for `s`.
  const declared = (types: Types, s: string, k: string) => {
    const { all, secrets } = declare(types, [{ id: "s", name: s }]);
    const relay = new types.Relay("relay", {
      config: { name: "relay", Value: (all[0]!.credentials as any).Value },
    });
    const key = new types.Secret("k", {
      config: {
        name: k,
        Value: (relay.credentials as any).Key,
        label: secrets[0]!.outputRef("name"),
      },
    });
    // The relay comes before `s`, so that it is refreshed after the turn of
    // `s`.
    return [all[0]!, relay, ...all.slice(1), key];
  };

  it("rotates its key for a later consumer after its own refresh failed", async () => {
    const live = createLive();
    const types = define(live);
    const runtime = createRuntime();
    await runtime.deploy("first", declared(types, "s", "k"));
    live.failing.add("relay");

    // `s` and `k` are replaced in a new process, so each needs a new value.
    const error = await runtime
      .nextProcess("second", declared(types, "s2", "k2"))
      .then(
        () => undefined,
        (error: Error) => error,
      );

    expect(error?.message).toContain("refused relay");
    expect(error?.message).not.toContain("secret:k");
    expect(count(live, "rotate Key")).toBe(1);
    expect(stale(live, { s2: "Value", k2: "Key" })).toEqual([]);
    runtime.close();
  });
});
