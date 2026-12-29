import { isDeepStrictEqual } from "node:util";
import * as v from "valibot";
import { afterEach, expect, it, vi } from "vitest";
import {
  collectResourceGraph,
  resource,
  ResourceOperationPendingError,
  stateless,
  type BaseResource,
} from "./helpers/resources";
import { deployStateless, ResourceCycleError } from "../src";
import { createRuntime } from "./helpers/deployment-runtime";
import { rng } from "./helpers/random-scenarios";

const scope = { app: "test", stage: "dev" };
type Node = { weight: number; parents: number[] };

function provider(interruptAt?: number) {
  const live = new Map<string, number[]>();
  const writes: string[] = [];
  let boundaries = 0;

  function boundary() {
    if (++boundaries === interruptAt) throw new Error("interrupted");
  }

  const read = vi.fn(async (name: string) => {
    boundary();
    const result = live.get(name);
    boundary();
    return result;
  });

  async function write(name: string, inputs: number[]) {
    boundary();
    writes.push(name);
    live.set(name, inputs);
    boundary();
  }

  const Sum = resource<{
    Key: { name: string };
    CreateParams: { name: string; inputs: number[] };
    UpdateParams: { inputs: number[] };
    ReadResult: { total: number };
  }>({ type: "test/graph/Sum", deletes: false, provider: "test" })
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      inputs: {
        propertyType: "param",
        presence: "required",
        value: v.array(v.number()),
      },
      total: {
        propertyType: "computed",
        presence: "required",
        value: v.number(),
      },
    } as const)
    .defineOperations({
      create: ({ name, inputs }) => write(name, inputs),
      update: ({ name }, _, { inputs }) => write(name, inputs),
      async read({ name }) {
        return { total: live.get(name)!.reduce((a, b) => a + b, 0) };
      },
      async delete({ name }) {
        live.delete(name);
      },
    });
  const StatelessSum = stateless(Sum, {
    config: ["name", "inputs"],
    async deploy(resource, context) {
      const params = await resource.getParams();
      const { name, inputs } = params;
      const current = await context.until(() => read(name));
      const matches = (values?: number[]) =>
        values?.length === inputs.length &&
        values.every((value, i) => value === inputs[i]);

      if (!matches(current)) {
        await context.change(current ? "update" : "create", () =>
          write(name, inputs),
        );
        await context.until(() => read(name), matches);
      }

      return { ...params, total: inputs.reduce((a, b) => a + b, 0) };
    },
  });

  async function graph(
    nodes: Node[],
    mode: "stateless" | "stateful" = "stateless",
  ) {
    const { resources } = await collectResourceGraph(
      () => {
        const Type = mode === "stateless" ? StatelessSum : Sum;
        const sums: InstanceType<typeof Type>[] = [];

        for (const { weight, parents } of nodes) {
          const name = String(sums.length);
          const inputs = [
            weight,
            ...parents.map((i) => sums[i].outputRef("total")),
          ];
          sums.push(new Type(name, { config: { name, inputs } }));
        }
      },
      { mode, scope },
    );
    return resources;
  }

  return {
    graph,
    live,
    writes,
    read,
    get boundaries() {
      return boundaries;
    },
  };
}

function expected(nodes: Node[]) {
  const totals: number[] = [];
  const values = new Map<string, number[]>();

  for (const [index, { weight, parents }] of nodes.entries()) {
    const inputs = [weight, ...parents.map((i) => totals[i])];
    values.set(String(index), inputs);
    totals.push(inputs.reduce((a, b) => a + b));
  }

  return values;
}

afterEach(() => vi.useRealTimers());

it.each(Array.from({ length: 32 }, (_, seed) => seed))(
  "resolves a changing graph in either input order (seed %i)",
  async (seed) => {
    const random = rng(seed);
    const cloud = provider();
    const nodes: Node[] = [];

    function add() {
      const parents = nodes.map((_, i) => i).filter(() => random() < 0.35);
      nodes.push({ weight: 1 + Math.floor(random() * 100), parents });
    }

    const count = 5 + Math.floor(random() * 12);

    while (nodes.length < count) add();

    const check = async () => {
      const values = expected(nodes);
      const changed = [...values]
        .filter(
          ([name, inputs]) => !isDeepStrictEqual(cloud.live.get(name), inputs),
        )
        .map(([name]) => name);
      cloud.writes.length = 0;
      await deployStateless((await cloud.graph(nodes)).reverse(), scope);
      expect(cloud.live).toEqual(values);
      expect([...cloud.writes].sort()).toEqual(changed.sort());
      cloud.writes.length = 0;
      await deployStateless(await cloud.graph(nodes), scope);
      expect(cloud.writes).toEqual([]);
    };

    await check();
    nodes[0].weight++;
    await check();
    cloud.live.set("1", [-1]);
    await check();
    add();
    nodes.at(-1)!.parents = [0, 1, 0];
    await check();
    nodes.at(-1)!.parents = [2];
    await check();
    const retained = new Map(cloud.live);
    nodes.pop();
    cloud.writes.length = 0;
    await deployStateless(await cloud.graph(nodes), scope);
    expect(cloud.live).toEqual(retained);
    expect(cloud.writes).toEqual([]);
  },
);

const diamond = [
  { weight: 1, parents: [] },
  { weight: 3, parents: [0] },
  { weight: 5, parents: [0] },
  { weight: 7, parents: [2, 1] },
];

it("agrees with the stateful reconciler on a shared dependency and its consumers", async () => {
  const stateful = provider();
  const stateless = provider();
  const resources: BaseResource[] = [];
  const runtime = createRuntime(resources, "comparison");

  try {
    for (const [i, weight] of [1, 2, 2].entries()) {
      const graph = [{ weight, parents: [] }, ...diamond.slice(1)];
      resources.splice(
        0,
        resources.length,
        ...(await stateful.graph(graph, "stateful")),
      );
      stateful.writes.length = stateless.writes.length = 0;
      await runtime.run(`run-${i}`);
      await deployStateless(await stateless.graph(graph), scope);
      expect(stateless.live).toEqual(expected(graph));
      expect(stateless.live).toEqual(stateful.live);
      expect(stateless.writes.sort()).toEqual(stateful.writes.sort());
    }
  } finally {
    runtime.close();
  }
});

it("resumes after interruption before or after each provider operation", async () => {
  const baseline = provider();
  await deployStateless(await baseline.graph(diamond), scope);

  for (let cut = 1; cut <= baseline.boundaries; cut++) {
    const cloud = provider(cut);
    const deploy = async () =>
      deployStateless(await cloud.graph(diamond), scope);
    await expect(deploy()).rejects.toThrow("interrupted");
    expect(cloud.boundaries).toBe(cut);
    await deploy();
    expect(cloud.live).toEqual(expected(diamond));
    await deploy();
    expect(cloud.writes.sort()).toEqual(["0", "1", "2", "3"]);
  }
});

it("rejects dependencies from another collection even when IDs match", async () => {
  const cloud = provider();
  const [other] = await cloud.graph(diamond);
  const graph = await cloud.graph(diamond);
  graph[0] = other;
  await expect(deployStateless(graph, scope)).rejects.toThrow(
    "outside this deployment",
  );
  expect(cloud.read).not.toHaveBeenCalled();
});

it("rejects cycles before deploying any independent nodes", async () => {
  const cloud = provider();
  const graph = await cloud.graph(diamond);
  vi.spyOn(graph[1], "getDependencies").mockReturnValue([graph[3]]);
  await expect(deployStateless(graph, scope)).rejects.toThrow(
    ResourceCycleError,
  );
  expect(cloud.read).not.toHaveBeenCalled();
});

it("waits for confirmation before resolving downstream references without repeating the write", async () => {
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
  const cloud = provider();
  cloud.read
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(
      new ResourceOperationPendingError("pending", { retryAfterMs: 100 }),
    )
    .mockResolvedValueOnce([-1]);
  await deployStateless(await cloud.graph(diamond), scope);
  expect(cloud.read.mock.calls.slice(0, 4)).toEqual([
    ["0"],
    ["0"],
    ["0"],
    ["0"],
  ]);
  expect(cloud.writes.sort()).toEqual(["0", "1", "2", "3"]);
  expect(cloud.live).toEqual(expected(diamond));
});

it("stops before the consumers when the provider never confirms a write", async () => {
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
  const cloud = provider();
  cloud.read.mockResolvedValue(undefined);
  await expect(
    deployStateless(await cloud.graph(diamond), scope),
  ).rejects.toThrow("Unconfirmed: 0");
  expect(cloud.writes).toEqual(["0"]);
});
