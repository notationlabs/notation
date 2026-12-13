/**
 * Destroy when the code declares a cycle that deploy cannot create. Deploy
 * refuses such code before any change, so the cloud still has what the last
 * successful deploy made, and destroy must be able to delete it without
 * another deploy.
 */
import { expect, it } from "vitest";
import { ResourceCycleError } from "../../src/cycles";
import {
  defineWorld,
  n,
  type CodeResource,
  type TypeInfo,
} from "../helpers/fake-cloud";
import { createRuntime } from "../helpers/in-memory-runtime";

const free: Record<string, TypeInfo> = { A: { blocks: [] } };
const blocking: Record<string, TypeInfo> = { A: { blocks: ["A"] } };

/** `ids`, each without a dependency. */
const independent = (ids: string[]): CodeResource[] =>
  ids.map((id) => ({ id, type: "A", deps: [] }));

/**
 * Deploys `old`, and returns a function that declares the same resources by
 * ID, without their old dependencies, where each resource of `loop` depends on
 * the next one through `dependOn`.
 */
async function deployed(
  types: Record<string, TypeInfo>,
  old: CodeResource[],
  loop: string[],
) {
  const world = defineWorld(types);
  const runtime = createRuntime({ registry: world.registry });
  await runtime.deploy("old", world.declare(old, {}));
  world.calls.length = 0;
  const declare = () => {
    const ids = old.map(({ id }) => id).sort();
    const resources = world.declare(independent(ids), {});
    const byId = new Map(resources.map((item) => [item.id, item]));
    loop.forEach((id, index) =>
      byId.get(id)!.dependOn(byId.get(loop[(index + 1) % loop.length]!)!),
    );
    return resources;
  };
  return { world, runtime, declare };
}

it("deletes independent resources that the code puts in a cycle, though deploy refuses the cycle", async () => {
  const { world, runtime, declare } = await deployed(
    free,
    independent(["a", "b", "c", "other"]),
    ["a", "b", "c"],
  );

  const refused = await runtime.deploy("next", declare()).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(ResourceCycleError.is(refused)).toBe(true);
  expect(world.calls).toEqual([]);
  await runtime.destroy("end", declare());

  expect(world.live.size).toBe(0);
  expect(await runtime.state.values()).toEqual([]);
  runtime.close();
});

it("deletes a resource that depends on itself in code", async () => {
  const { world, runtime, declare } = await deployed(
    free,
    independent(["a", "b"]),
    ["a"],
  );
  await runtime.destroy("end", declare());

  expect(world.live.size).toBe(0);
  runtime.close();
});

// The provider refuses the delete of a resource that another one uses. Only
// state shows which one uses the other.
it.each([
  { user: "a", used: "b", position: "before" },
  { user: "b", used: "a", position: "after" },
])(
  "deletes the resource that uses another one first, when the code declares it $position the other",
  async ({ user, used }) => {
    const ids = [used, user, "c"];
    const { world, runtime, declare } = await deployed(
      blocking,
      ids.map((id) => ({
        id,
        type: "A",
        deps: id === user ? [n(used)] : [],
      })),
      ["a", "b"],
    );
    await runtime.destroy("end", declare());

    const deletes = world.calls.filter((call) => /delete [ab]$/.test(call));
    expect(deletes).toEqual([`delete ${user}`, `delete ${used}`]);
    expect(world.live.size).toBe(0);
    runtime.close();
  },
);

it("keeps the record of a resource whose delete the provider refuses, deletes the rest, and finishes in the next destroy", async () => {
  const { world, runtime, declare } = await deployed(
    blocking,
    [
      { id: "a", type: "A", deps: [] },
      { id: "b", type: "A", deps: [n("a")] },
      { id: "other", type: "A", deps: [] },
    ],
    ["a", "b"],
  );
  world.failing.add("delete b");
  await expect(runtime.destroy("first", declare())).rejects.toThrow(
    "delete b failed",
  );

  // `b` still uses `a`, so `a` stays too.
  const left = (await runtime.state.values()).map(({ id }) => id).sort();
  expect(left).toEqual(["a", "b"]);
  expect([...world.live.keys()].sort()).toEqual(["a", "b"]);
  await runtime.abandon("first");
  await runtime.destroy("second", declare());
  expect(world.live.size).toBe(0);
  expect(await runtime.state.values()).toEqual([]);
  runtime.close();
});
