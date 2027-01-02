import * as v from "valibot";
import { afterEach, expect, it, vi } from "vitest";
import type { ReconcilerEvent } from "../src/events";
import { createPlan } from "../src/planner";
import { RunReporter } from "../src/run";
import { createRuntime } from "./helpers/deployment-runtime";
import { resource } from "./helpers/resources";

type Params = {
  timeout: number;
  options: { enabled: boolean };
  secret: string;
  env: Record<string, string>;
};

const initial: Params = {
  timeout: 0,
  options: { enabled: false },
  secret: "first",
  env: { token: "secret" },
};

function fixture(crashAfterStep?: string, crashInRun?: string) {
  const remote = { ...initial };
  const read = vi.fn(async () => ({ ...remote }));
  const update = vi.fn(async (_key: unknown, _patch: unknown) => undefined);
  const Item = resource<{
    Key: {};
    CreateParams: Params;
    UpdateParams: Params;
    ReadResult: {};
  }>({
    type: "test/read-lag/Item",
    provider: "test",
    deletes: false,
    readLag: 60,
  })
    .defineSchema({
      timeout: {
        propertyType: "param",
        presence: "required",
        value: v.number(),
      },
      options: {
        propertyType: "param",
        presence: "required",
        value: v.object({ enabled: v.boolean() }),
      },
      secret: {
        propertyType: "param",
        presence: "required",
        sensitive: true,
        value: v.string(),
      },
      env: {
        propertyType: "param",
        presence: "required",
        sensitive: { path: ["*"] },
        value: v.record(v.string(), v.string()),
      },
    })
    .defineOperations({
      create: async () => undefined,
      read,
      update,
      delete: async () => undefined,
    });
  const resources = [new Item("item", { config: initial })];
  const events: ReconcilerEvent[] = [];
  const reporter = new RunReporter(
    "deploy",
    (event) => void events.push(event),
  );
  const runtime = createRuntime(resources, "read-lag", {
    driftDetection: true,
    crashAfterStep,
    crashInRun,
    emit: reporter.emit,
  });
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  return {
    ...runtime,
    remote,
    read,
    now,
    update,
    events,
    advanceClock: (ms: number) => clock.mockReturnValue(now + ms),
    configure(params: Partial<Params>) {
      resources[0] = new Item("item", { config: { ...initial, ...params } });
    },
    async plan() {
      const plan = await createPlan({
        resources,
        state: runtime.state,
        app: "shop",
        stage: "prod",
      });
      return plan.nodes[0]!;
    },
    async report() {
      await reporter.start(resources, runtime.state);
      await runtime.run("report");
      return reporter.finish("ok");
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("ignores an old value even after a fresh read, until the deadline", async ({
  onTestFinished,
}) => {
  const test = fixture();
  onTestFinished(test.close);
  await test.run("create");
  test.configure({ timeout: 10 });
  test.remote.timeout = 10;
  await test.run("update");
  expect(await test.plan()).not.toHaveProperty("ignoredDrift");

  test.remote.timeout = 0;
  test.advanceClock(59_999);
  expect(await test.plan()).toMatchObject({
    decision: "noop",
    ignoredDrift: ["timeout"],
  });
  const result = await test.report();
  expect(result.resources[0]).toMatchObject({
    outcome: "unchanged",
    ignoredDrift: ["timeout"],
  });
  expect(
    test.events.find((event) => event.event === "reconciler.resource.finished"),
  ).toMatchObject({
    resourceId: "item",
    ignoredDrift: ["timeout"],
  });
  expect(test.update).toHaveBeenCalledOnce();

  test.advanceClock(60_000);
  expect(await test.plan()).toMatchObject({ decision: "drift-update" });
  await test.run("repair");
  expect(test.update).toHaveBeenCalledTimes(2);
});

it("repairs a third value and keeps separate deadlines for other fields", async ({
  onTestFinished,
}) => {
  const test = fixture();
  onTestFinished(test.close);
  await test.run("create");
  test.configure({ timeout: 10, options: { enabled: true } });
  await test.run("update");
  test.advanceClock(20_000);
  test.remote.timeout = 3;
  expect(await test.plan()).toMatchObject({
    decision: "drift-update",
    ignoredDrift: ["options"],
    changes: [{ field: "timeout" }],
  });
  await test.run("repair");
  expect(test.update.mock.calls.at(-1)?.[1]).toEqual({ timeout: 10 });
  expect((await test.state.get("item"))?.recentUpdates).toEqual({
    timeout: { previous: 3, at: test.now + 20_000 },
    options: { previous: { enabled: false }, at: test.now },
  });
  test.advanceClock(60_000);
  expect(await test.plan()).toMatchObject({
    decision: "drift-update",
    ignoredDrift: ["timeout"],
  });
});

it("never records sensitive fields or ignores a stale secret", async ({
  onTestFinished,
}) => {
  const test = fixture();
  onTestFinished(test.close);
  await test.run("create");
  test.configure({ timeout: 9, secret: "second", env: { token: "new" } });
  await test.run("update");
  expect((await test.state.get("item"))?.recentUpdates).toEqual({
    timeout: { previous: 0, at: test.now },
  });
  expect(await test.plan()).toMatchObject({
    decision: "drift-update",
    ignoredDrift: ["timeout"],
  });
});

it("applies the same rule when finishing a failed read after an update", async ({
  onTestFinished,
}) => {
  const test = fixture();
  onTestFinished(test.close);
  await test.run("create");
  test.configure({ timeout: 10 });
  // The read before the update works, and the one after it fails.
  test.read
    .mockResolvedValueOnce({ ...test.remote })
    .mockRejectedValueOnce(new Error("read interrupted"));
  await expect(test.run("update")).rejects.toThrow("read interrupted");
  expect(await test.state.get("item")).toMatchObject({
    needsRead: true,
    recentUpdates: { timeout: { previous: 0, at: test.now } },
  });
  const result = await test.report();
  expect(result.resources[0]).toMatchObject({
    outcome: "unchanged",
    ignoredDrift: ["timeout"],
  });
  expect(test.update).toHaveBeenCalledOnce();
});

it("reuses the time of the drift read when a deploy resumes after expiry", async ({
  onTestFinished,
}) => {
  const test = fixture("notation:deploy:item:drift-read:read:time", "check");
  onTestFinished(test.close);
  await test.run("create");
  test.configure({ timeout: 10 });
  await test.run("update");
  await expect(test.run("check")).rejects.toThrow("simulated process crash");
  await test.abandon("check");
  test.advanceClock(90_000);
  await test.run("check");
  expect(test.update).toHaveBeenCalledOnce();
  expect(await test.plan()).toMatchObject({ decision: "drift-update" });
});

it("keeps the original update time across a crash after the provider call", async ({
  onTestFinished,
}) => {
  const test = fixture("notation:deploy:item:update:remote:attempt:0");
  onTestFinished(test.close);
  await test.run("create");
  test.configure({ timeout: 10 });
  await expect(test.run("update")).rejects.toThrow("simulated process crash");
  await test.abandon("update");
  test.advanceClock(90_000);
  await test.run("update");
  expect(test.update).toHaveBeenCalledOnce();
  expect((await test.state.get("item"))?.recentUpdates).toEqual({
    timeout: { previous: 0, at: test.now },
  });
  expect(await test.plan()).toMatchObject({ decision: "drift-update" });
});
