/**
 * A type with `replaceCreatesFirst` whose key comes from code, such as a KV
 * value, can get back the key of an instance that an earlier deploy retired
 * and failed to delete.
 */
import * as v from "valibot";
import {
  resource,
  ResourceAlreadyExistsError,
  ResourceNotFoundError,
} from "../helpers/resources";
import { expect, it } from "vitest";
import { createPlan } from "../../src/planner";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

/** What create does when the key exists. KV values refuse. */
type OnExisting = "overwrites" | "refuses" | "reports exists";

function createWorld(existing: OnExisting, { reads = true } = {}) {
  const live = new Map<string, string>();
  const calls: string[] = [];
  const failing = new Set<string>();
  const Entry = resource<any>({
    type: "test/retired-key/entry",
    deletes: false,
    provider: "test",
    replaceCreatesFirst: true,
  })
    .defineSchema({
      key: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      text: { propertyType: "param", presence: "required", value: v.string() },
    } as any)
    .defineOperations({
      create: async ({ key, text }: any) => {
        if (live.has(key) && existing !== "overwrites") {
          throw existing === "refuses"
            ? new Error(`${key} is taken`)
            : new ResourceAlreadyExistsError(`${key} exists`);
        }
        calls.push(`create ${key}`);
        live.set(key, text);
      },
      ...(reads
        ? {
            read: async ({ key }: any) => {
              if (!live.has(key)) throw new ResourceNotFoundError(key);
              return { key, text: live.get(key) };
            },
          }
        : {}),
      update: async ({ key }: any, _patch: any, { text }: any) => {
        calls.push(`update ${key}`);
        live.set(key, text);
      },
      delete: async ({ key }: any) => {
        if (failing.has(key)) throw new Error(`${key} is in use`);
        calls.push(`delete ${key}`);
        live.delete(key);
      },
    } as any);
  const registry = createResourceRegistry([Entry]);
  const runtime = createRuntime({ registry });
  const declare = (key: string, text = "text") => [
    new Entry("entry", { config: { key, text } }),
  ];
  return { live, calls, failing, registry, runtime, declare };
}

type World = ReturnType<typeof createWorld>;

/** Retires `old`, and fails to delete it. */
async function retireOld({ runtime, failing, calls, declare }: World) {
  await runtime.deploy("first", declare("old"));
  failing.add("old");
  await expect(runtime.deploy("second", declare("new"))).rejects.toThrow(
    "old is in use",
  );
  failing.clear();
  calls.length = 0;
}

it.each<[OnExisting, string[], { reads?: boolean }?]>([
  ["overwrites", ["create old", "delete new"]],
  ["overwrites", ["create old", "delete new"], { reads: false }],
  ["reports exists", ["delete new"]],
])(
  "keeps the resource whose key code takes back, when create %s (%j)",
  async (existing, expected, options) => {
    const world = createWorld(existing, options);
    const { runtime, live, calls, declare } = world;
    await retireOld(world);

    const { nodes } = await createPlan({
      resources: declare("old"),
      state: runtime.state,
      app: "shop",
      stage: "prod",
      registry: world.registry,
    });
    await runtime.deploy("third", declare("old"));

    expect(calls).toEqual(expected);
    expect([...live.keys()]).toEqual(["old"]);
    const record = await runtime.state.get("entry");
    expect(record).toMatchObject({ params: { key: "old" } });
    expect(record!.retired).toBeUndefined();
    // The plan does not show a delete of `old`.
    expect(nodes.map(({ decision }) => decision)).toEqual(["replace"]);
    calls.length = 0;
    await runtime.deploy("fourth", declare("old"));
    expect(calls).toEqual([]);
    runtime.close();
  },
);

// The create of a KV value fails with a message that tells the user to
// delete the key and deploy again.
it("keeps the resource that it creates after the user deleted the key that create refused", async () => {
  const world = createWorld("refuses");
  const { runtime, live, calls, declare } = world;
  await retireOld(world);
  await expect(runtime.deploy("third", declare("old"))).rejects.toThrow(
    "old is taken",
  );
  // The failed create leaves the record as it was.
  expect(await runtime.state.get("entry")).toMatchObject({
    params: { key: "new" },
    retired: [{ params: { key: "old" } }],
  });

  live.delete("old");
  await runtime.deploy("fourth", declare("old"));

  expect(calls).toEqual(["create old", "delete new"]);
  expect([...live.keys()]).toEqual(["old"]);
  runtime.close();
});
