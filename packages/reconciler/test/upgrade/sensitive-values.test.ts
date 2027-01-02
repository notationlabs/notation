/**
 * The first runs after an upgrade from v0.45.0, which kept sensitive values in
 * state. `records/sensitive-0.45.0.json` holds the records that it wrote when
 * it deployed `declareRecorded`, with one more resource, `orphan`.
 */
import fs from "node:fs";
import path from "node:path";
import * as R from "@notation/resource";
import { afterEach, beforeEach, expect, it } from "vitest";
import { clearHeldCredentials } from "../../src/credentials";
import { resourceStateStore } from "../../src/durable";
import type { ResourceRecord } from "../../src/durable/stores";
import { createPlan } from "../../src/planner";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";
import { declareRecorded, sensitiveCloud } from "../helpers/sensitive-item";

const records: ResourceRecord[] = JSON.parse(
  fs.readFileSync(
    path.join(import.meta.dirname, "records", "sensitive-0.45.0.json"),
    "utf8",
  ),
);

let cloud: ReturnType<typeof sensitiveCloud>;
let runtime: ReturnType<typeof createRuntime>;
beforeEach(async () => {
  clearHeldCredentials();
  cloud = sensitiveCloud(R);
  runtime = createRuntime({
    driftDetection: true,
    registry: createResourceRegistry([cloud.Item]),
  });
  for (const record of records) {
    const { name, ...params } = record.params as { name: string };
    cloud.live.set(name, { name, ...params });
    await runtime.stores
      .store(resourceStateStore, runtime.state.storeId(record.id))
      .update(() => record);
  }
});
afterEach(() => runtime.close());

const orphan = () =>
  new cloud.Item("orphan", {
    config: { name: "orphan", Secret: "private-orphan" },
  });
const unchanged = () => [...declareRecorded(cloud), orphan()];
const plan = (resources: R.BaseResource[]) =>
  createPlan({
    app: "shop",
    stage: "prod",
    resources,
    state: runtime.state,
    registry: createResourceRegistry([cloud.Item]),
  });
const changedFields = (planned: Awaited<ReturnType<typeof plan>>) =>
  planned.nodes.flatMap(({ changes }) =>
    (changes ?? []).map(({ field }) => field),
  );

it("plans nothing, and the first deploy rewrites the records without a call that changes a resource", async () => {
  expect(JSON.stringify(await runtime.state.values())).toContain("private-");

  const planned = await plan(unchanged());
  expect(planned.nodes.map(({ decision }) => decision)).toEqual([
    "noop",
    "noop",
    "noop",
    "noop",
  ]);
  await runtime.nextProcess("upgrade", unchanged());

  expect(cloud.takeCalls()).toEqual([]);
  const text = JSON.stringify([planned, runtime.events]) + runtime.dump();
  expect(text).not.toContain("private-");
  expect(text).toContain("$sensitive");

  const before = await runtime.state.values();
  await runtime.nextProcess("again", unchanged());
  expect(await runtime.state.values()).toEqual(before);
});

it("finds a changed value of a string field and of a field with a path, before and after the upgrade", async () => {
  const change = {
    Secret: "private-new",
    Env: { KEY: "private-key", MODE: "private-other" },
  };
  for (const upgraded of [false, true]) {
    if (upgraded) await runtime.nextProcess("upgrade", unchanged());
    clearHeldCredentials();
    const planned = await plan([...declareRecorded(cloud, change), orphan()]);
    expect(changedFields(planned)).toEqual(["Secret", "Env.MODE"]);
    expect(JSON.stringify(planned)).not.toContain("private-");
  }

  await runtime.nextProcess("change", [
    ...declareRecorded(cloud, change),
    orphan(),
  ]);

  expect(cloud.takeCalls()).toEqual([
    ["update", "app", change, expect.objectContaining({ Size: 1 })],
  ]);
  expect(runtime.dump()).not.toContain("private-");
});

it("applies a change straight after the upgrade", async () => {
  await runtime.nextProcess("change", [
    ...declareRecorded(cloud, { Env: { KEY: "private-new" } }),
    orphan(),
  ]);

  expect(cloud.takeCalls()).toEqual([
    [
      "update",
      "app",
      { Env: { KEY: "private-new" } },
      // This process still read the value from the old record.
      expect.objectContaining({ Secret: "private-secret" }),
    ],
  ]);
  expect(JSON.stringify(runtime.events) + runtime.dump()).not.toContain(
    "private-",
  );
});

it("deletes a resource that is no longer in code", async () => {
  await runtime.nextProcess("remove", declareRecorded(cloud));

  expect(cloud.takeCalls()).toEqual([
    ["delete", "orphan", expect.objectContaining({ name: "orphan" })],
  ]);
  expect(JSON.stringify(runtime.events) + runtime.dump()).not.toContain(
    "private-",
  );
});

it("destroys everything from the old records", async () => {
  await runtime.destroy("destroy", unchanged());

  expect(cloud.live.size).toBe(0);
  expect(await runtime.state.values()).toEqual([]);
  expect(JSON.stringify(runtime.events) + runtime.dump()).not.toContain(
    "private-",
  );
});
