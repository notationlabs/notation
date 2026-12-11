/**
 * Tests of the apply graph. The scenarios come from the models that the
 * graph was designed with: the shapes of the API Gateway and R2 types that
 * ship today, and generic shapes that no shipped type forms yet. Each runs
 * through a durable deploy against a fake cloud that refuses a delete while
 * a resource that blocks it still uses it, and a create or update that uses
 * a resource that does not exist.
 */
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type BaseResource,
  type ResourceType,
} from "@notation/resource";
import type { StateNode } from "@notation/state";
import { describe, expect, it } from "vitest";
import {
  applyNodeId,
  buildApplyGraph,
  type CredentialConsumers,
} from "../src/apply-graph";
import { orderDeployUnits } from "../src/cycles";
import { createPlan } from "../src/planner";
import {
  createResourceRegistry,
  type ResourceRegistry,
} from "../src/resource-registry";
import { createRuntime } from "./credentials-runtime";

type TypeInfo = {
  /** The types whose delete this type blocks. */
  blocks: string[];
  /** A generated name, which makes a replace create-first. */
  createFirst?: boolean;
};

/**
 * A dependency of a resource. A `key` dependency's name is an immutable
 * param, so that a new name replaces the dependent. Any other is a param
 * that an update changes.
 */
type Dep = { id: string; key: boolean };
type CodeResource = { id: string; type: string; deps: Dep[] };
type Scenario = {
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
  keys: string[];
  links: string[];
};

type Op = "create" | "update" | "delete";

/** A fake cloud for the types of a scenario, keyed by physical name. */
function defineWorld(types: Record<string, TypeInfo>) {
  const live = new Map<string, Live>();
  const calls: string[] = [];
  /** Each fails once, the first time its resource reaches it. */
  const failing = new Set<string>();
  const typeOf = (name: string) => `test/apply-graph/${name}` as ResourceType;
  const blocks = (user: Live, name: string) =>
    types[user.type]!.blocks.includes(live.get(name)!.type) &&
    [...user.keys, ...user.links].includes(name);
  const fail = (op: Op, rid: string) => {
    if (failing.delete(`${op} ${rid}`)) {
      throw new Error(`${op} ${rid} failed`);
    }
  };
  const assertExist = (name: string, names: string[]) => {
    const missing = names.find((used) => !live.has(used));
    if (missing)
      throw new Error(`${name} uses ${missing}, which does not exist`);
  };

  const classes = Object.fromEntries(
    Object.entries(types).map(([name, info]) => {
      const Class = resource({
        type: typeOf(name),
        provider: "test",
        blocksDeleteOf: info.blocks.map(typeOf),
      })
        .defineSchema({
          name: {
            presence: "required",
            propertyType: "param",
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
        } as any)
        .defineOperations({
          create: async (params: any) => {
            fail("create", params.rid);
            assertExist(params.name, [...params.keys, ...params.links]);
            if (live.has(params.name)) {
              throw new Error(`${params.name} already exists`);
            }
            live.set(params.name, {
              rid: params.rid,
              type: name,
              path: params.path,
              keys: params.keys,
              links: params.links,
            });
            calls.push(`create ${params.rid}`);
          },
          read: async (key: any) => {
            const found = live.get(key.name);
            if (!found)
              throw new ResourceNotFoundError(`${key.name} not found`);
            return {
              name: key.name,
              rid: found.rid,
              path: found.path,
              keys: found.keys,
              links: found.links,
            } as any;
          },
          update: async (key: any, _patch: any, params: any) => {
            fail("update", params.rid);
            const found = live.get(key.name);
            if (!found) throw new Error(`${key.name} does not exist`);
            assertExist(key.name, params.links);
            found.links = params.links;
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
            calls.push(`delete ${found.rid}`);
          },
        });
      return [name, Class];
    }),
  );
  const registry = createResourceRegistry(Object.values(classes) as any);

  /**
   * Declares the resources of `code`, in its order. A dependency on a
   * resource that comes later is a contribution, which makes a cycle.
   */
  function declare(code: CodeResource[], paths: Record<string, string>) {
    const byId = new Map<string, BaseResource>();
    const ref = (dep: Dep) => byId.get(dep.id)!.outputRef("name");
    for (const { id, type, deps } of code) {
      const info = types[type]!;
      const declared = deps.filter((dep) => byId.has(dep.id));
      const Class = classes[type] as any;
      const instance: BaseResource = new Class(id, {
        config: {
          ...(info.createFirst ? {} : { name: id }),
          rid: id,
          path: paths[id] ?? "/",
          keys: declared.filter((dep) => dep.key).map(ref),
          links: declared.filter((dep) => !dep.key).map(ref),
        },
      });
      for (const dep of declared) instance.dependOn(byId.get(dep.id)!);
      byId.set(id, instance);
    }
    for (const [index, { id, deps }] of code.entries()) {
      const forward = deps.filter(
        (dep) => code.findIndex((resource) => resource.id === dep.id) > index,
      );
      if (forward.length > 0) {
        byId.get(id)!.contribute({ links: forward.map(ref) } as any);
      }
    }
    return [...byId.values()];
  }

  /**
   * The ways in which the cloud does not match `code`: a resource that is
   * missing, uses other resources than its dependencies, or has the wrong
   * path, and a resource that no code declares.
   */
  function mismatches(code: CodeResource[], paths: Record<string, string>) {
    const problems: string[] = [];
    const nameOf = (rid: string) =>
      [...live.entries()].find(([, item]) => item.rid === rid)?.[0];
    for (const { id, deps } of code) {
      const name = nameOf(id);
      const found = name && live.get(name);
      if (!found) {
        problems.push(`${id} is missing`);
        continue;
      }
      if (found.path !== (paths[id] ?? "/"))
        problems.push(`${id} has an old path`);
      const uses = [...found.keys, ...found.links].sort();
      const expected = deps.map((dep) => nameOf(dep.id)).sort();
      if (JSON.stringify(uses) !== JSON.stringify(expected)) {
        problems.push(`${id} uses ${uses}, not ${expected}`);
      }
    }
    const ids = new Set(code.map(({ id }) => id));
    const counts = new Map<string, number>();
    for (const { rid } of live.values()) {
      counts.set(rid, (counts.get(rid) ?? 0) + 1);
      if (!ids.has(rid)) problems.push(`${rid} is left over`);
    }
    for (const [rid, count] of counts) {
      if (count > 1) problems.push(`${rid} has ${count} instances`);
    }
    return problems;
  }

  return { live, calls, failing, registry, declare, mismatches };
}

/** Runs the old code, then the next code, and returns the world. */
async function deployScenario(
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

const k = (id: string): Dep => ({ id, key: true });
const n = (id: string): Dep => ({ id, key: false });

// The types that ship today: which types block the delete of which, and
// which are replaced create-first.
const real: Record<string, TypeInfo> = {
  Fn: { blocks: [], createFirst: true },
  Api: { blocks: [], createFirst: true },
  Integration: { blocks: ["Api"] },
  Authorizer: { blocks: ["Api"] },
  Route: { blocks: ["Api", "Integration", "Authorizer"] },
  Stage: { blocks: ["Api"] },
  Bucket: { blocks: [] },
  Domain: { blocks: ["Bucket"] },
  Lifecycle: { blocks: ["Bucket"] },
  Public: { blocks: ["Bucket"] },
};
const apiCode: CodeResource[] = [
  { id: "fn", type: "Fn", deps: [] },
  { id: "api", type: "Api", deps: [] },
  { id: "int1", type: "Integration", deps: [k("api"), n("fn")] },
  { id: "int2", type: "Integration", deps: [k("api"), n("fn")] },
  { id: "auth", type: "Authorizer", deps: [k("api")] },
  { id: "r1", type: "Route", deps: [k("api"), n("int1"), n("auth")] },
  { id: "r2", type: "Route", deps: [k("api"), n("int2"), n("auth")] },
  { id: "stage", type: "Stage", deps: [k("api")] },
];
const repointed = apiCode.map((resource) =>
  resource.id === "r1"
    ? { ...resource, deps: [k("api"), n("int2"), n("auth")] }
    : resource,
);
const bucketCode: CodeResource[] = [
  { id: "bucket", type: "Bucket", deps: [] },
  { id: "domain", type: "Domain", deps: [k("bucket")] },
  { id: "rule", type: "Lifecycle", deps: [k("bucket")] },
  { id: "public", type: "Public", deps: [k("bucket")] },
];
const same = (
  code: CodeResource[],
  forced: string[],
  types = real,
): Scenario => ({ types, old: code, next: code, forced });

const scenarios: Record<string, Scenario> = {
  "the API, replaced create-first, with integrations, an authorizer and routes that use it":
    same(apiCode, ["api"]),
  "an integration, replaced delete-first, which a route blocks": same(apiCode, [
    "int1",
  ]),
  "an integration and the authorizer, replaced at once, which one route both uses":
    same(apiCode, ["int1", "auth"]),
  "two integrations and the authorizer, replaced at once, with routes that share them":
    same(apiCode, ["int1", "int2", "auth"]),
  "an integration replaced while a route moves away from it in code": {
    types: real,
    old: apiCode,
    next: repointed,
    forced: ["int1"],
  },
  "an integration removed from code while the route that used it moves away": {
    types: real,
    old: apiCode,
    next: repointed.filter(({ id }) => id !== "int1"),
    forced: [],
  },
  "an integration removed from code and the authorizer replaced": {
    types: real,
    old: apiCode,
    next: repointed.filter(({ id }) => id !== "int1"),
    forced: ["auth"],
  },
  "a bucket, replaced delete-first, with three resources that block it": same(
    bucketCode,
    ["bucket"],
  ),
  "a bucket replaced while a resource that blocks it is removed from code": {
    types: real,
    old: bucketCode,
    next: bucketCode.filter(({ id }) => id !== "public"),
    forced: ["bucket"],
  },
  "an edge reversed in code, with the blocking type replaced create-first": {
    types: {
      Y: { blocks: [] },
      D: { blocks: ["Y"], createFirst: true },
    },
    old: [
      { id: "y", type: "Y", deps: [] },
      { id: "d", type: "D", deps: [n("y")] },
    ],
    next: [
      { id: "d", type: "D", deps: [] },
      { id: "y", type: "Y", deps: [n("d")] },
    ],
    forced: ["d", "y"],
  },
  "an edge reversed in code, with both types replaced delete-first": {
    types: { Y: { blocks: [] }, D: { blocks: ["Y"] } },
    old: [
      { id: "y", type: "Y", deps: [] },
      { id: "d", type: "D", deps: [n("y")] },
    ],
    next: [
      { id: "d", type: "D", deps: [] },
      { id: "y", type: "Y", deps: [n("d")] },
    ],
    forced: ["d", "y"],
  },
  "the API replaced delete-first, with a route that blocks it and an integration":
    same(apiCode, ["api"], { ...real, Api: { blocks: [] } }),
  "a cycle, with its placeholder replaced": same(
    [
      { id: "p", type: "P", deps: [n("m")] },
      { id: "m", type: "M", deps: [n("p")] },
    ],
    ["p"],
    { P: { blocks: [] }, M: { blocks: ["P"] } },
  ),
  "a cycle, with the member that blocks the placeholder replaced": same(
    [
      { id: "p", type: "P", deps: [n("m")] },
      { id: "m", type: "M", deps: [n("p")] },
    ],
    ["m"],
    { P: { blocks: [] }, M: { blocks: ["P"] } },
  ),
  "a cycle of create-first types, with both replaced": same(
    [
      { id: "p", type: "P", deps: [n("m")] },
      { id: "m", type: "M", deps: [n("p")] },
    ],
    ["p", "m"],
    {
      P: { blocks: [], createFirst: true },
      M: { blocks: [], createFirst: true },
    },
  ),
  "a chain of three, each blocking the one before, with the first two replaced":
    same(
      [
        { id: "a", type: "A", deps: [] },
        { id: "b", type: "B", deps: [n("a")] },
        { id: "c", type: "C", deps: [n("b")] },
      ],
      ["a", "b"],
      { A: { blocks: [] }, B: { blocks: ["A"] }, C: { blocks: ["B"] } },
    ),
};

describe("apply graph", () => {
  describe("deploys each scenario of the models in one deploy", () => {
    it.each(Object.entries(scenarios))("%s", async (_name, scenario) => {
      const { world, runtime, paths, error } = await deployScenario(scenario);

      expect(error).toBeUndefined();
      expect(world.mismatches(scenario.next, paths)).toEqual([]);
      runtime.close();
    });
  });

  // A failure of each operation of each resource, then a deploy without
  // failures, which must leave the cloud as the code says.
  describe("converges on the next deploy after a failure", () => {
    const cases = Object.entries(scenarios).flatMap(([name, scenario]) =>
      [
        ...new Set([...scenario.old, ...scenario.next].map(({ id }) => id)),
      ].flatMap((rid) =>
        (["create", "update", "delete"] as Op[]).map((op) => ({
          name,
          scenario,
          failure: { op, rid },
        })),
      ),
    );
    it.each(cases)(
      "$name, when $failure.op $failure.rid fails",
      async ({ scenario, failure }) => {
        const { world, runtime, paths, next } = await deployScenario(
          scenario,
          failure,
        );
        await runtime.abandon("next");
        world.failing.clear();
        await runtime.deploy("again", next());

        expect(world.mismatches(scenario.next, paths)).toEqual([]);
        runtime.close();
      },
    );
  });

  it("deletes only the records that block the delete-first replace, and only what fails depends on stays as it is", async () => {
    const { world, runtime, error } = await deployScenario(
      same(apiCode, ["int1"]),
      { op: "create", rid: "int1" },
    );

    // r1 blocks int1, so it was deleted first. int1's create failed, so r1,
    // which needs it, is left. Every other resource is as it was.
    expect(error).toMatchObject({
      name: "ResourcesFailedError",
      failed: [{ resourceId: "int1", message: "create int1 failed" }],
      blocked: [{ resourceId: "r1", after: ["int1"] }],
    });
    expect(world.calls).toEqual(["delete r1", "delete int1"]);
    expect(await runtime.state.get("r1")).toBeUndefined();
    runtime.close();
  });
});

describe("cycles that deploy refuses", () => {
  const cycle = (types: Record<string, TypeInfo>): Scenario => ({
    types,
    old: [],
    next: [
      { id: "p", type: "P", deps: [n("m")] },
      { id: "m", type: "M", deps: [n("p")] },
    ],
    forced: [],
  });

  it.each([
    {
      name: "members that block each other's delete",
      types: { P: { blocks: ["M"] }, M: { blocks: ["P"] } },
      message: "The resources p and m depend on each other",
    },
    {
      name: "a placeholder that blocks the delete of a member it takes a contribution from",
      types: { P: { blocks: ["M"] }, M: { blocks: [] } },
      message: "p takes contributions from m",
    },
  ])("refuses $name before any change", async ({ types, message }) => {
    const { world, runtime, error } = await deployScenario(cycle(types));

    expect(error).toMatchObject({ name: "ResourceCycleError" });
    expect((error as Error).message).toContain(message);
    expect(world.calls).toEqual([]);
    // The plan refuses it too.
    await expect(
      createPlan({
        resources: world.declare(cycle(types).next, {}),
        state: runtime.state,
        app: "shop",
        stage: "prod",
      }),
    ).rejects.toThrow(message);
    runtime.close();
  });
});

describe("buildApplyGraph", () => {
  function record(
    id: string,
    type: string,
    dependsOn: string[],
    retired: string[][] = [],
  ): StateNode {
    return {
      version: 1,
      id,
      type: `test/apply-graph/${type}`,
      provider: "test",
      config: {},
      params: {},
      output: {},
      dependsOn,
      lastOperation: "create",
      lastOperationAt: "2026-01-01T00:00:00.000Z",
      ...(retired.length > 0
        ? {
            retired: retired.map((edges) => ({
              params: {},
              output: {},
              dependsOn: edges,
            })),
          }
        : {}),
    } as StateNode;
  }

  /** The graph of `code`, with records whose edges are those of `state`. */
  function graphOf(
    types: Record<string, TypeInfo>,
    code: CodeResource[],
    state: Record<
      string,
      { type: string; edges: string[]; retired?: string[][] }
    >,
    credentials?: CredentialConsumers[],
  ) {
    const world = defineWorld(types);
    const resources = world.declare(code, {});
    return buildApplyGraph({
      units: orderDeployUnits(resources),
      records: Object.entries(state).map(([id, { type, edges, retired }]) =>
        record(id, type, edges, retired),
      ),
      registry: world.registry as ResourceRegistry,
      credentials,
    });
  }
  const stateOf = (code: CodeResource[]) =>
    Object.fromEntries(
      code.map(({ id, type, deps }) => [
        id,
        { type, edges: deps.map((dep) => dep.id) },
      ]),
    );
  const afterOf = (graph: ReturnType<typeof graphOf>, id: string) =>
    graph.nodes.find((node) => node.id === id)?.after;
  /** The records that the `del-for` nodes for `replaced` delete, by ID. */
  const cascadeOf = (graph: ReturnType<typeof graphOf>, replaced: string) =>
    graph.nodes
      .filter((node) => node.kind === "del-for" && node.replaced === replaced)
      .map(({ resourceId, retiredOnly }) => ({
        id: resourceId,
        retiredOnly: Boolean(retiredOnly),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  const position = (graph: ReturnType<typeof graphOf>, id: string) =>
    graph.nodes.findIndex((node) => node.id === id);
  /** Whether node `id` waits for node `earlier`, through any edges. */
  const waitsFor = (
    graph: ReturnType<typeof graphOf>,
    id: string,
    earlier: string,
  ): boolean =>
    (afterOf(graph, id) ?? []).some(
      (edge) => edge.id === earlier || waitsFor(graph, edge.id, earlier),
    );

  it("gives each resource a decide, replace-delete and apply node, in a topological order", () => {
    const graph = graphOf(real, bucketCode, {});

    expect(graph.nodes.map((node) => node.id)).toEqual([
      "decide:bucket",
      "replace-delete:bucket",
      "apply:bucket",
      "decide:domain",
      "replace-delete:domain",
      "apply:domain",
      "decide:rule",
      "replace-delete:rule",
      "apply:rule",
      "decide:public",
      "replace-delete:public",
      "apply:public",
    ]);
    expect(afterOf(graph, "decide:domain")).toEqual([
      { id: "apply:bucket", kind: "dependency" },
    ]);
    expect(afterOf(graph, "apply:domain")).toEqual([
      { id: "decide:domain", kind: "sequence" },
      { id: "replace-delete:domain", kind: "sequence" },
    ]);
  });

  it("deletes the records that block a resource's delete in a node for each, before its replace-delete", () => {
    const graph = graphOf(real, bucketCode, stateOf(bucketCode));

    expect(cascadeOf(graph, "bucket")).toEqual([
      { id: "domain", retiredOnly: false },
      { id: "public", retiredOnly: false },
      { id: "rule", retiredOnly: false },
    ]);
    expect(afterOf(graph, "replace-delete:bucket")).toEqual(
      expect.arrayContaining([
        { id: "del-for:domain:bucket", kind: "sequence" },
        { id: "del-for:rule:bucket", kind: "sequence" },
        { id: "del-for:public:bucket", kind: "sequence" },
      ]),
    );
    // The dependent decides after the node that may delete its record.
    expect(afterOf(graph, "decide:domain")).toEqual(
      expect.arrayContaining([
        { id: "del-for:domain:bucket", kind: "ordering" },
      ]),
    );
    expect(afterOf(graph, "del-for:domain:bucket")).toEqual([
      { id: "decide:bucket", kind: "sequence" },
    ]);
  });

  it("chains the delete nodes of a record that blocks several resources, and deletes it after the records that block it", () => {
    const graph = graphOf(real, apiCode, stateOf(apiCode));

    // r1 blocks api, int1 and auth, and int1 and auth block api.
    expect(cascadeOf(graph, "api").map(({ id }) => id)).toEqual([
      "auth",
      "int1",
      "int2",
      "r1",
      "r2",
      "stage",
    ]);
    expect(cascadeOf(graph, "int1")).toEqual([
      { id: "r1", retiredOnly: false },
    ]);
    expect(afterOf(graph, "del-for:int1:api")).toEqual(
      expect.arrayContaining([{ id: "del-for:r1:api", kind: "sequence" }]),
    );
    const r1Deletes = graph.nodes
      .filter((node) => node.kind === "del-for" && node.resourceId === "r1")
      .map((node) => node.id);
    expect(r1Deletes).toHaveLength(3);
    for (const [index, id] of r1Deletes.entries()) {
      if (index === 0) continue;
      expect(afterOf(graph, id)).toEqual(
        expect.arrayContaining([
          { id: r1Deletes[index - 1], kind: "ordering" },
        ]),
      );
    }
  });

  it("follows the edges of a retired instance, and applies a record that code moved away before the delete", () => {
    const graph = graphOf(real, repointed, {
      ...stateOf(apiCode),
      int1: { type: "Integration", edges: ["api", "fn"] },
    });

    // In code, r1 uses int2, but its record still uses int1. r1 is applied
    // before int1's delete, which moves it away.
    expect(cascadeOf(graph, "int1")).toEqual([{ id: "r1", retiredOnly: true }]);
    expect(waitsFor(graph, "replace-delete:int1", "apply:r1")).toBe(true);
    const retired = graphOf(real, bucketCode, {
      bucket: { type: "Bucket", edges: [] },
      domain: { type: "Domain", edges: [], retired: [["bucket"]] },
    });
    expect(cascadeOf(retired, "bucket")).toEqual([
      { id: "domain", retiredOnly: false },
    ]);
  });

  it("deletes only the retired instances of a record that is applied before the resource it blocks decides", () => {
    // In code, y depends on d. d's record still uses y, so its delete blocks
    // y's, but d is applied before y decides, with its edges in code.
    const graph = graphOf(
      { Y: { blocks: [] }, D: { blocks: ["Y"], createFirst: true } },
      [
        { id: "d", type: "D", deps: [] },
        { id: "y", type: "Y", deps: [n("d")] },
      ],
      { y: { type: "Y", edges: [] }, d: { type: "D", edges: ["y"] } },
    );

    expect(cascadeOf(graph, "y")).toEqual([{ id: "d", retiredOnly: true }]);
    expect(afterOf(graph, "del-for:d:y")).toEqual(
      expect.arrayContaining([
        { id: "decide:y", kind: "sequence" },
        { id: "apply:d", kind: "sequence" },
      ]),
    );
    expect(position(graph, "apply:d")).toBeLessThan(
      position(graph, "del-for:d:y"),
    );
  });

  it("deletes each record of a chain after the records that block it", () => {
    const code: CodeResource[] = [
      { id: "a", type: "A", deps: [] },
      { id: "b", type: "B", deps: [n("a")] },
      { id: "c", type: "C", deps: [n("b")] },
    ];
    const graph = graphOf(
      { A: { blocks: [] }, B: { blocks: ["A"] }, C: { blocks: ["B"] } },
      code,
      stateOf(code),
    );

    expect(cascadeOf(graph, "a")).toEqual([
      { id: "b", retiredOnly: false },
      { id: "c", retiredOnly: false },
    ]);
    expect(afterOf(graph, "del-for:b:a")).toEqual(
      expect.arrayContaining([{ id: "del-for:c:a", kind: "sequence" }]),
    );
    expect(position(graph, "del-for:c:a")).toBeLessThan(
      position(graph, "del-for:b:a"),
    );
  });

  const ids = (graph: ReturnType<typeof graphOf>, kind: string) =>
    graph.nodes.filter((node) => node.kind === kind).map((node) => node.id);
  const bucketConsumers = (rotates = true): CredentialConsumers[] => [
    {
      producer: "bucket",
      consumers: ["public", "rule", "domain"],
      rotates,
    },
  ];

  it("chains the consumers of a producer in a topological order, from the last node of one to the decide of the next", () => {
    const graph = graphOf(real, bucketCode, {}, bucketConsumers());

    expect(afterOf(graph, "decide:rule")).toEqual([
      { id: "apply:bucket", kind: "dependency" },
      { id: "apply:domain", kind: "ordering" },
    ]);
    expect(afterOf(graph, "decide:public")).toEqual([
      { id: "apply:bucket", kind: "dependency" },
      { id: "apply:rule", kind: "ordering" },
    ]);
  });

  it("gives the producer an obtain node for each consumer, after its decide and before it acts, after every earlier consumer", () => {
    const graph = graphOf(real, bucketCode, {}, bucketConsumers());

    expect(ids(graph, "obtain")).toEqual([
      "obtain:bucket:domain",
      "obtain:bucket:rule",
      "obtain:bucket:public",
    ]);
    expect(graph.nodes.find(({ id }) => id === "obtain:bucket:rule")).toEqual(
      expect.objectContaining({ resourceId: "bucket", consumer: "rule" }),
    );
    expect(afterOf(graph, "obtain:bucket:public")).toEqual([
      { id: "decide:public", kind: "sequence" },
      { id: "apply:domain", kind: "ordering" },
      { id: "apply:rule", kind: "ordering" },
      // The nodes that write the bucket's record, one at a time.
      { id: "obtain:bucket:rule", kind: "ordering" },
    ]);
    expect(afterOf(graph, "replace-delete:rule")).toContainEqual({
      id: "obtain:bucket:rule",
      kind: "sequence",
    });
    expect(afterOf(graph, "apply:rule")).toContainEqual({
      id: "obtain:bucket:rule",
      kind: "sequence",
    });
  });

  it("refreshes each consumer after its own obtain node and after each later one", () => {
    const graph = graphOf(real, bucketCode, {}, bucketConsumers());

    expect(ids(graph, "refresh").sort()).toEqual([
      "refresh:domain:bucket:domain",
      "refresh:domain:bucket:public",
      "refresh:domain:bucket:rule",
      "refresh:public:bucket:public",
      "refresh:rule:bucket:public",
      "refresh:rule:bucket:rule",
    ]);
    expect(afterOf(graph, "refresh:domain:bucket:rule")).toEqual([
      { id: "apply:domain", kind: "sequence" },
      { id: "obtain:bucket:rule", kind: "sequence" },
      // The refreshes of the same consumer, one at a time.
      { id: "refresh:domain:bucket:domain", kind: "ordering" },
    ]);
    // Only the refresh after the consumer's own obtain node checks its
    // record when nothing was rotated.
    expect(
      graph.nodes
        .filter((node) => node.kind === "refresh" && node.taken)
        .map((node) => node.id)
        .sort(),
    ).toEqual([
      "refresh:domain:bucket:domain",
      "refresh:public:bucket:public",
      "refresh:rule:bucket:rule",
    ]);
  });

  it("refreshes no consumer of a producer that cannot rotate", () => {
    const graph = graphOf(real, bucketCode, {}, bucketConsumers(false));

    expect(ids(graph, "obtain")).toHaveLength(3);
    expect(ids(graph, "refresh")).toEqual([]);
  });

  it("deletes the records that block a consumer's delete only after its obtain node", () => {
    const graph = graphOf(real, apiCode, stateOf(apiCode), [
      { producer: "fn", consumers: ["int1", "int2"], rotates: true },
    ]);

    expect(afterOf(graph, "del-for:r1:int1")).toContainEqual({
      id: "obtain:fn:int1",
      kind: "sequence",
    });
  });

  describe("in a cycle", () => {
    const types = {
      X: { blocks: [] },
      P: { blocks: [] },
      M: { blocks: [] },
    };

    it("gives a placeholder a turn for each phase, and chains a later member after its first phase", () => {
      const code: CodeResource[] = [
        { id: "x", type: "X", deps: [] },
        { id: "p", type: "P", deps: [n("m"), n("x")] },
        { id: "m", type: "M", deps: [n("p"), n("x")] },
      ];
      const graph = graphOf(types, code, {}, [
        { producer: "x", consumers: ["p", "m"], rotates: true },
      ]);

      expect(afterOf(graph, "obtain:x:m")).toEqual([
        { id: "decide:m", kind: "sequence" },
        { id: "apply:p", kind: "ordering" },
        { id: "obtain:x:p", kind: "ordering" },
      ]);
      // The second phase of `p` decides, then `x` obtains for that decision,
      // then `p` is updated.
      expect(afterOf(graph, "full-decide:p")).toContainEqual({
        id: "apply:m",
        kind: "dependency",
      });
      expect(afterOf(graph, "obtain:x:p:full")).toEqual([
        { id: "full-decide:p", kind: "sequence" },
        { id: "apply:p", kind: "ordering" },
        { id: "apply:m", kind: "ordering" },
        { id: "obtain:x:m", kind: "ordering" },
      ]);
      expect(afterOf(graph, "full:p")).toEqual([
        { id: "full-decide:p", kind: "sequence" },
        { id: "obtain:x:p:full", kind: "sequence" },
      ]);
      // The full node of `p` takes the version that `x:obtain@m` left, so
      // `p` is refreshed only after its own last turn, and `m` after it too.
      expect(ids(graph, "refresh").sort()).toEqual([
        "refresh:m:x:m",
        "refresh:m:x:p:full",
        "refresh:p:x:p:full",
      ]);
      expect(graph.nodes.find(({ id }) => id === "refresh:p:x:p:full")).toEqual(
        expect.objectContaining({
          taken: true,
          after: [
            { id: "full:p", kind: "sequence" },
            { id: "obtain:x:p:full", kind: "sequence" },
          ],
        }),
      );
    });

    it("gives a placeholder that takes the credential of a member of its cycle only through a contribution an obtain node for its second phase only", () => {
      const code: CodeResource[] = [
        { id: "p", type: "P", deps: [n("m")] },
        { id: "m", type: "M", deps: [n("p")] },
        { id: "c", type: "X", deps: [n("m")] },
      ];
      const graph = graphOf(types, code, {}, [
        { producer: "m", consumers: ["p", "c"], rotates: true },
      ]);

      expect(ids(graph, "obtain")).toEqual(["obtain:m:p:full", "obtain:m:c"]);
      expect(afterOf(graph, "decide:c")).toContainEqual({
        id: "full:p",
        kind: "ordering",
      });
      expect(ids(graph, "refresh").sort()).toEqual([
        "refresh:c:m:c",
        "refresh:p:m:c",
        "refresh:p:m:p:full",
      ]);
    });

    // `p1` and `p2` both take a contribution from `m`, so both are
    // placeholders.
    const twoPlaceholders: CodeResource[] = [
      { id: "p1", type: "P", deps: [n("m")] },
      { id: "p2", type: "P", deps: [n("m")] },
      { id: "m", type: "M", deps: [n("p1"), n("p2")] },
    ];

    it.each([
      { name: "the first takes the second's", takes: [["p2", "p1"]] },
      { name: "the second takes the first's", takes: [["p1", "p2"]] },
      {
        name: "each takes the other's",
        takes: [
          ["p1", "p2"],
          ["p2", "p1"],
        ],
      },
    ])(
      "runs the second phases of two placeholders one after the other when $name credential",
      ({ takes }) => {
        const graph = graphOf(
          types,
          twoPlaceholders,
          {},
          takes.map(([producer, consumer]) => ({
            producer: producer!,
            consumers: [consumer!],
            rotates: true,
          })),
        );

        expect(afterOf(graph, "full-decide:p2")).toContainEqual({
          id: "full:p1",
          kind: "ordering",
        });
        for (const [producer, consumer] of takes) {
          const obtain = `obtain:${producer}:${consumer}:full`;
          // The obtain node writes the producer's record, which the full
          // nodes of the producer read and write, so it runs before or
          // after them.
          expect(
            waitsFor(graph, `full-decide:${producer}`, obtain) ||
              waitsFor(graph, obtain, `full:${producer}`),
          ).toBe(true);
        }
      },
    );
  });

  it("gives each node a unique ID", () => {
    expect(applyNodeId("del-for", "a:b", { replaced: "c" })).toBe(
      "del-for:a%3Ab:c",
    );
    const graph = graphOf(real, apiCode, stateOf(apiCode));
    const ids = graph.nodes.map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
