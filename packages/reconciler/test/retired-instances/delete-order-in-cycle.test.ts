/**
 * The retired instances of the members of a cycle depend on each other. The
 * cleanup first deletes the instance that blocks the delete of the other, so
 * that the cloud never refuses a delete because a retired instance still
 * uses the resource.
 */
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type BaseResource,
  type ResourceType,
} from "../helpers/resources";
import { expect, it } from "vitest";
import { createResourceRegistry } from "../../src/resource-registry";
import { deployScenario, type Scenario } from "../helpers/fake-cloud";
import { createRuntime } from "../helpers/in-memory-runtime";

/**
 * A fake cloud with two types whose names are generated, so that a replace
 * of either creates first. A rule blocks the delete of a bus that it uses,
 * and a bus does not block the delete of a rule.
 */
function defineWorld() {
  const live = new Map<
    string,
    { rid: string; type: string; path: string; keys: string[]; links: string[] }
  >();
  const uses = (item: { keys: string[]; links: string[] }) => [
    ...item.keys,
    ...item.links,
  ];
  const define = (type: ResourceType, blocksDeleteOf: ResourceType[]) =>
    resource({ type, deletes: false, provider: "test", blocksDeleteOf })
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
          physicalName: { maxLength: 64 },
        },
        rid: { presence: "required", propertyType: "param", value: v.string() },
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
          const item = {
            rid: params.rid,
            type,
            path: params.path,
            keys: params.keys ?? [],
            links: params.links ?? [],
          };
          const missing = uses(item).find((name) => !live.has(name));
          if (missing) throw new Error(`${missing} does not exist`);
          live.set(params.name, item);
        },
        read: async (key: any) => {
          const found = live.get(key.name);
          if (!found) throw new ResourceNotFoundError(`${key.name} not found`);
          const { rid, path, keys, links } = found;
          return { name: key.name, rid, path, keys, links } as any;
        },
        update: async (key: any, _patch: any, params: any) => {
          const found = live.get(key.name);
          if (!found) throw new Error(`${key.name} does not exist`);
          found.links = params.links ?? [];
        },
        delete: async (key: any) => {
          const found = live.get(key.name);
          if (!found) throw new ResourceNotFoundError(`${key.name} not found`);
          const user = [...live.values()].find(
            (other) =>
              other !== found &&
              uses(other).includes(key.name) &&
              other.type === Rule.type &&
              found.type === Bus.type,
          );
          if (user) throw new Error(`${found.rid} is in use by ${user.rid}`);
          live.delete(key.name);
        },
      } as any);
  const Bus = define("test/retired-loop/bus", []);
  const Rule = define("test/retired-loop/rule", ["test/retired-loop/bus"]);
  const registry = createResourceRegistry([Bus, Rule] as any);

  /**
   * The rule uses the bus by an immutable param, and the bus links to the
   * rule by a contribution, which makes a cycle.
   */
  function declare(busPath: string): BaseResource[] {
    const bus = new Bus("bus", {
      config: { rid: "bus", path: busPath } as any,
    });
    const rule = new Rule("rule", {
      config: {
        rid: "rule",
        path: "/",
        keys: [bus.outputRef("name")],
      } as any,
    });
    rule.dependOn(bus);
    bus.contribute({ links: [rule.outputRef("name")] } as any);
    return [bus, rule];
  }

  return { live, registry, declare };
}

it("deletes the retired instance of a cycle member that blocks the delete of the other first", async () => {
  const world = defineWorld();
  const runtime = createRuntime({ registry: world.registry });
  try {
    await runtime.deploy("old", world.declare("/"));
    const old = new Set(world.live.keys());

    // A new path replaces the bus, and its new name replaces the rule. Both
    // replaces create first, which retires both old instances. The old rule
    // still uses the old bus.
    await runtime.deploy("next", world.declare("/new/"));

    expect([...world.live.keys()].filter((name) => old.has(name))).toEqual([]);
    expect([...world.live.values()].map(({ rid }) => rid).sort()).toEqual([
      "bus",
      "rule",
    ]);
  } finally {
    runtime.close();
  }
});

/** Scenarios found by `apply-graph.property.test.ts`. */
const scenarios: Scenario[] = [
  {
    types: {
      T0: { blocks: [], createFirst: true },
      T1: { blocks: ["T2"], createFirst: true },
      T2: { blocks: [], createFirst: true },
    },
    old: [
      { id: "x0", type: "T1", deps: [] },
      { id: "x1", type: "T1", deps: [] },
      { id: "x2", type: "T2", deps: [] },
      { id: "x3", type: "T2", deps: [{ id: "x0", key: false }] },
      {
        id: "x4",
        type: "T2",
        deps: [
          { id: "x1", key: true },
          { id: "x6", key: false },
        ],
      },
      {
        id: "x5",
        type: "T0",
        deps: [
          { id: "x2", key: false },
          { id: "x3", key: true },
        ],
      },
      {
        id: "x6",
        type: "T1",
        deps: [
          { id: "x1", key: true },
          { id: "x4", key: true },
        ],
      },
    ],
    next: [
      { id: "x0", type: "T1", deps: [] },
      { id: "x3", type: "T2", deps: [] },
      {
        id: "x4",
        type: "T2",
        deps: [
          { id: "x6", key: false },
          { id: "x0", key: false },
          { id: "x3", key: false },
        ],
      },
      { id: "x6", type: "T1", deps: [{ id: "x4", key: true }] },
      {
        id: "x2",
        type: "T2",
        deps: [
          { id: "x0", key: false },
          { id: "x3", key: true },
          { id: "x4", key: true },
        ],
      },
      {
        id: "x5",
        type: "T0",
        deps: [
          { id: "x2", key: false },
          { id: "x3", key: true },
        ],
      },
    ],
    forced: ["x5"],
  },
  {
    types: {
      T0: { blocks: ["T1", "T2"], createFirst: true },
      T1: { blocks: [], createFirst: true },
      T2: { blocks: ["T0", "T2"], createFirst: true },
    },
    old: [
      { id: "x0", type: "T2", deps: [] },
      { id: "x1", type: "T2", deps: [] },
      { id: "x2", type: "T2", deps: [] },
      {
        id: "x3",
        type: "T1",
        deps: [
          { id: "x1", key: false },
          { id: "x2", key: false },
          { id: "x5", key: false },
        ],
      },
      {
        id: "x4",
        type: "T1",
        deps: [
          { id: "x2", key: false },
          { id: "x3", key: false },
        ],
      },
      { id: "x5", type: "T0", deps: [{ id: "x3", key: true }] },
    ],
    next: [
      { id: "x0", type: "T2", deps: [] },
      { id: "x1", type: "T2", deps: [{ id: "x0", key: true }] },
      { id: "x2", type: "T2", deps: [] },
      {
        id: "x3",
        type: "T1",
        deps: [
          { id: "x1", key: false },
          { id: "x2", key: false },
          { id: "x5", key: false },
        ],
      },
      { id: "x5", type: "T0", deps: [{ id: "x3", key: true }] },
      {
        id: "x4",
        type: "T1",
        deps: [
          { id: "x2", key: false },
          { id: "x3", key: false },
        ],
      },
    ],
    forced: ["x0", "x1", "x3"],
  },
];

it.each(scenarios.map((scenario, index) => ({ index, scenario })))(
  "deletes a loop of retired instances, scenario $index",
  async ({ scenario }) => {
    const { world, runtime, paths, error } = await deployScenario(scenario);
    try {
      expect(error).toBeUndefined();
      expect(world.mismatches(scenario.next, paths)).toEqual([]);
    } finally {
      runtime.close();
    }
  },
);
