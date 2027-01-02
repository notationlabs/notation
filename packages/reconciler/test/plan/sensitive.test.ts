import { credentialSourceResource, resource } from "../helpers/resources";
import { all, text } from "@notation/resource";
import { MemoryStateBackend } from "@notation/state";
import * as v from "valibot";
import { expect, it } from "vitest";
import type { ReconcilerEvent } from "../../src/events";
import { createPlan } from "../../src/planner";
import { createResourceRegistry } from "../../src/resource-registry";
import { SCRUBBED } from "@notation/utils";
import { messageScrubber } from "../../src/sensitive";
import { createRuntime } from "../helpers/in-memory-runtime";

const scope = { app: "shop", stage: "prod" };
const hidden = { $hidden: true };
type Params = { name: string; Secret: string; Env: Record<string, string> };
const desired: Params = {
  name: "app",
  Secret: "private-token",
  Env: { KEY: "private-key" },
};

function defineResource() {
  let live = desired;
  const Item = resource<{
    Key: { name: string };
    CreateParams: Params;
    UpdateParams: Omit<Params, "name">;
    ReadResult: {};
  }>({ type: "test/plan/sensitive", deletes: false, provider: "test" })
    .defineSchema({
      name: {
        propertyType: "param",
        primaryKey: true,
        immutable: true,
        presence: "required",
        value: v.string(),
      },
      Secret: {
        propertyType: "param",
        presence: "required",
        value: v.string(),
        sensitive: true,
      },
      Env: {
        propertyType: "param",
        presence: "required",
        value: v.record(v.string(), v.string()),
        sensitive: { path: ["*"] },
      },
    } as const)
    .defineOperations({
      publicUrls: ({ output }) => ["https://" + output.name + ".example.org"],
      create: async () => {},
      read: async () => live,
      update: async (_key, patch) => {
        live = { ...live, ...patch };
      },
      delete: async () => {},
    });
  return {
    Item,
    declare: (config: Params = desired) => [new Item("app", { config })],
    drift: () => {
      live = {
        ...desired,
        Secret: "private-remote",
        Env: { KEY: "private-other" },
      };
    },
    current: () => live,
  };
}

it("hides secrets in create, update and drift plans and in events, and applies the real patch", async () => {
  const { declare, drift, current } = defineResource();
  const runtime = createRuntime({ driftDetection: true });
  const plan = (config = desired) =>
    createPlan({ ...scope, resources: declare(config), state: runtime.state });
  const masked = { name: "app", Secret: hidden, Env: { KEY: hidden } };
  expect((await plan()).nodes[0]).toMatchObject({
    decision: "create",
    params: masked,
  });
  await runtime.deploy("create", declare());
  const update = await plan({ ...desired, Secret: "private-new" });
  expect(update.nodes[0]).toMatchObject({
    decision: "update",
    params: masked,
    diff: { updated: { Secret: hidden } },
    changes: [
      { field: "Secret", before: hidden, after: hidden, beforeFrom: "state" },
    ],
  });
  drift();
  const repair = await plan();
  const diff = { Secret: hidden, Env: { KEY: hidden } };
  expect(repair.nodes[0]).toMatchObject({
    decision: "drift-update",
    params: masked,
    diff: { updated: diff },
    changes: ["Secret", "Env.KEY"].map((field) => ({
      field,
      before: hidden,
      after: hidden,
      beforeFrom: "cloud",
    })),
  });
  await runtime.deploy("repair", declare());
  expect(runtime.events).toContainEqual(
    expect.objectContaining({ event: "reconciler.drift.detected", diff }),
  );
  expect(JSON.stringify([update, repair, runtime.events])).not.toContain(
    "private-",
  );
  expect(current()).toEqual(desired);
  expect(runtime.dump()).not.toContain("private-");
  runtime.close();
});

it("uses the registered schema for retired instances and orphans, and omits params without a schema", async () => {
  const { Item } = defineResource();
  const instance = {
    config: {},
    params: { ...desired, dropped: "private-obsolete" },
    output: {},
    dependsOn: [],
  };
  const record = {
    ...instance,
    id: "old",
    type: Item.type,
    provider: "test",
    version: 1,
    lastOperation: "create" as const,
    lastOperationAt: "2026-07-22T00:00:00.000Z",
    retired: [{ ...instance, retiredAt: "2026-07-21T00:00:00.000Z" }],
  };
  const state = new MemoryStateBackend({
    old: record,
    gone: { ...record, id: "gone", type: "test/missing/item" },
    source: {
      ...record,
      id: "source",
      type: "test/missing/source",
      kind: "credential-source",
      retired: [],
    },
  });
  const { nodes } = await createPlan({
    ...scope,
    resources: [],
    state,
    registry: createResourceRegistry([Item]),
  });
  expect(
    nodes.filter(({ id }) => id === "old").map(({ params }) => params),
  ).toEqual([
    { name: "app", Secret: hidden, Env: { KEY: hidden } },
    { name: "app", Secret: hidden, Env: { KEY: hidden } },
  ]);
  for (const id of ["gone", "source"]) {
    const node = nodes.find((node) => node.id === id);
    expect(node).toBeDefined();
    expect(node).not.toHaveProperty("params");
  }
  expect(JSON.stringify(nodes)).not.toContain("private-");
});

it("hides sensitive source params in notices, warnings and the source plan", async () => {
  const Source = credentialSourceResource<{
    Params: { key: string };
    Value: string;
  }>({
    type: "test/plan/source",
    provider: "test",
  })
    .defineSchema({
      key: {
        propertyType: "param",
        presence: "required",
        sensitive: true,
        value: v.string(),
      },
      revision: {
        propertyType: "computed",
        presence: "required",
        sensitive: true,
        value: v.string(),
      },
      value: { propertyType: "credential", value: v.string() },
    } as const)
    .defineOperations({
      prefetch: async (sources, context) => {
        context.notify(`Fetching ${sources[0]!.params.key}`);
        return { prefetched: undefined, failed: [] };
      },
      read: async ({ key }, context) => {
        context.warn(`Reading ${key}`);
        return { revision: key };
      },
      loadCredential: async () => "unused",
    });
  const declare = (key: string) => [new Source("source", { config: { key } })];
  const runtime = createRuntime();
  await runtime.deploy("create", declare("private-old"));
  const events: ReconcilerEvent[] = [];
  const plan = await createPlan({
    ...scope,
    resources: declare("private-new"),
    state: runtime.state,
    emit: (event) => void events.push(event),
  });
  expect(plan.nodes[0]).toMatchObject({
    params: { key: hidden },
    diff: { updated: { key: hidden, revision: hidden } },
  });
  expect(events).toContainEqual(
    expect.objectContaining({ message: "Fetching <hidden>" }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({ message: "Reading <hidden>" }),
  );
  expect(JSON.stringify([plan, runtime.events, events])).not.toContain(
    "private-",
  );
  runtime.close();
});

it("removes values a read echoes from the failure and its event", async () => {
  const { declare } = defineResource();
  const runtime = createRuntime();
  await runtime.deploy("create", declare());
  const resources = declare();
  resources[0]!.read = async () => {
    throw new Error(`Bad token ${desired.Secret} and key ${desired.Env.KEY}`);
  };
  const events: ReconcilerEvent[] = [];
  await expect(
    createPlan({
      ...scope,
      resources,
      state: runtime.state,
      emit: (event) => void events.push(event),
    }),
  ).rejects.toThrow("Bad token <hidden> and key <hidden>");
  expect(events).toContainEqual(
    expect.objectContaining({
      event: "reconciler.operation.lifecycle",
      errorMessage: "Bad token <hidden> and key <hidden>",
    }),
  );
  expect(JSON.stringify(events)).not.toContain("private-");
  runtime.close();
});

it("hides a param derived from a sensitive output on the instance that reads it", async () => {
  const { Item, declare } = defineResource();
  const runtime = createRuntime();
  await runtime.deploy("create", declare());
  const producer = declare()[0]!;
  const reader = new Item("reader", {
    config: {
      ...desired,
      name: producer.outputRef("Secret").map((secret) => `key-${secret}`),
    },
  });
  const plan = await createPlan({
    ...scope,
    resources: [producer, reader],
    state: runtime.state,
  });
  expect(plan.nodes.find(({ id }) => id === "reader")?.params?.name).toEqual(
    hidden,
  );
  expect(JSON.stringify(plan)).not.toContain("private-");
  expect(Item.schema.name?.sensitive).toBeUndefined();
  runtime.close();
});

it("reports an invalid sensitive map entry by name in the read warning", async () => {
  const { declare } = defineResource();
  const runtime = createRuntime();
  await runtime.deploy("create", declare());
  const resources = declare();
  resources[0]!.read = async () => ({ ...desired, Env: { KEY: 123456789 } });
  const events: ReconcilerEvent[] = [];
  const plan = await createPlan({
    ...scope,
    resources,
    state: runtime.state,
    emit: (event) => void events.push(event),
  });
  expect(events).toContainEqual(
    expect.objectContaining({
      event: "reconciler.read.invalid-value",
      field: "Env",
      issues: ["KEY: Invalid sensitive value"],
    }),
  );
  expect(JSON.stringify([plan, events])).not.toMatch(/123456789|private-/);
  runtime.close();
});

it("removes a short value from a message only as a whole word", () => {
  const scrub = messageScrubber(
    {
      Secret: { propertyType: "param", presence: "required", sensitive: true },
    } as never,
    { Secret: "1" },
  );
  expect(scrub("status 401: 1 is not allowed")).toBe(
    `status 401: ${SCRUBBED} is not allowed`,
  );
});

it.each([
  { sensitive: true, at: (value: unknown) => value },
  { sensitive: { path: ["*"] }, at: (value: unknown) => value },
  {
    sensitive: { path: ["Variables", "*"] },
    at: (value: unknown) => ({ Variables: value }),
  },
])(
  "removes the values that a ref is combined with, and no word of the ref itself: $sensitive",
  ({ sensitive, at }) => {
    const { declare } = defineResource();
    const ref = declare()[0]!.outputRef("name");
    const scrub = messageScrubber(
      {
        Secret: { propertyType: "param", presence: "required", sensitive },
      } as never,
      { Secret: at(ref) },
      { Secret: at({ "~physicalName": "name" }) },
      { Secret: at(all([ref, text`${"private-whole"}`])) },
      { Secret: at([ref, text`${ref}:${"private-part"}`]) },
    );
    expect(
      scrub(
        "The output name of app must be a param, not private-whole or private-part",
      ),
    ).toBe(
      `The output name of app must be a param, not ${SCRUBBED} or ${SCRUBBED}`,
    );
  },
);

it("reads saved URLs and the last known group without loading the app", async () => {
  const { declare } = defineResource();
  const runtime = createRuntime({ driftDetection: true });
  const item = declare()[0]!;
  const group = { type: "test/group", id: "shop" };
  item.group = { ...group, parents: [] };
  await runtime.deploy("create", [item]);
  const plan = await createPlan({
    ...scope,
    resources: [],
    state: runtime.state,
  });
  expect(plan.urls).toEqual({ [item.id]: ["https://app.example.org"] });
  expect(plan.nodes[0]?.group).toEqual(group);
  expect(plan.nodes[0]?.changes).toEqual([]);
});
