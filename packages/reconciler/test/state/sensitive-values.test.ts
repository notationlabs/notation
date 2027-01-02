import * as R from "@notation/resource";
import { afterEach, beforeEach, expect, it } from "vitest";
import { clearHeldCredentials } from "../../src/credentials";
import { createPlan } from "../../src/planner";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";
import { declareRecorded, sensitiveCloud } from "../helpers/sensitive-item";

const config = {
  name: "app",
  Size: 1,
  Secret: "private-secret",
  Env: { KEY: "private-key", MODE: "private-mode" },
};
const missing = { $sensitive: expect.stringMatching(/^scrypt:[0-9a-f]{32}$/) };

let cloud: ReturnType<typeof sensitiveCloud>;
let runtime: ReturnType<typeof createRuntime>;
const start = (options: Parameters<typeof createRuntime>[0] = {}) => {
  runtime = createRuntime({
    driftDetection: true,
    registry: createResourceRegistry([cloud.Item, cloud.FoundItem]),
    ...options,
  });
};
beforeEach(() => {
  clearHeldCredentials();
  cloud = sensitiveCloud(R);
  start();
});
afterEach(() => runtime.close());

const app = (change = {}) =>
  new cloud.Item("app", { config: { ...config, ...change } });
const found = (change = {}) =>
  new cloud.FoundItem("app", { config: { ...config, ...change } });
const plan = (resources: R.BaseResource[]) => {
  clearHeldCredentials();
  return createPlan({
    app: "shop",
    stage: "prod",
    resources,
    state: runtime.state,
  });
};
/** Searches the state, the workflow logs and the events. */
const expectHidden = (...more: unknown[]) =>
  expect(
    JSON.stringify([runtime.events, ...more]) + runtime.dump(),
  ).not.toContain("private-");

it("sends the values to the provider, and keeps only hashes", async () => {
  const pinned = (Pin: string, change = {}) => app({ Pin, ...change });
  await runtime.nextProcess("create", [pinned("private-pin")]);
  expect(cloud.takeCalls()).toEqual([
    ["create", { ...config, Pin: "private-pin" }],
  ]);
  const [record] = await runtime.state.values();
  expect(record).toMatchObject({
    config: { Secret: missing, Env: { KEY: missing, MODE: missing } },
    params: { Secret: missing, Env: { KEY: missing, MODE: missing } },
    output: { Secret: missing, Token: missing, Mode: missing, Size: 1 },
  });

  await runtime.nextProcess("same", [pinned("private-pin")]);
  expect(cloud.takeCalls()).toEqual([]);

  const change = { Secret: "private-new", Size: 2 };
  const update = await plan([pinned("private-pin", change)]);
  expect(update.nodes[0]!.changes!.map(({ field }) => field)).toEqual([
    "Size",
    "Secret",
  ]);
  await runtime.nextProcess("update", [pinned("private-pin", change)]);
  // State no longer has the old Secret, and the code still has the keys.
  expect(cloud.takeCalls()).toEqual([
    [
      "update",
      "app",
      change,
      expect.not.objectContaining({ Secret: expect.anything() }),
    ],
  ]);

  const replace = await plan([pinned("private-other", change)]);
  expect(replace.nodes[0]).toMatchObject({
    decision: "replace",
    replaceFields: [{ name: "Pin", known: true }],
  });
  await runtime.nextProcess("replace", [pinned("private-other", change)]);
  expect(cloud.takeCalls()).toEqual([
    ["delete", "app", expect.anything()],
    ["create", { ...config, ...change, Pin: "private-other" }],
  ]);

  await runtime.destroy("destroy", [pinned("private-other", change)]);
  expect(cloud.live.size).toBe(0);
  expectHidden(update, replace);
});

it("finds a change that was made outside Notation, and restores the value", async () => {
  await runtime.nextProcess("create", [app()]);
  cloud.takeCalls();
  cloud.live.get("app")!.Env = { KEY: "private-key", MODE: "private-remote" };

  const planned = await plan([app()]);
  expect(planned.nodes[0]).toMatchObject({
    decision: "drift-update",
    changes: [{ field: "Env.MODE", beforeFrom: "cloud" }],
  });
  await runtime.nextProcess("repair", [app()]);

  expect(cloud.takeCalls()).toMatchObject([
    ["update", "app", { Env: config.Env }, {}],
  ]);
  expectHidden(planned);
});

it("treats an unset param with a sensitive default as unchanged when the code sets the default", async () => {
  await runtime.nextProcess("create", [app()]);
  cloud.takeCalls();

  const same = await plan([app({ Mode: "private-default" })]);
  const other = await plan([app({ Mode: "private-other" })]);

  expect(same.nodes[0]!.decision).toBe("noop");
  expect(other.nodes[0]).toMatchObject({
    decision: "update",
    changes: [{ field: "Mode" }],
  });
  expectHidden(same, other);
});

it("reads a sensitive output from the provider again for a resource that takes it", async () => {
  const [, producer, reader] = declareRecorded(cloud);
  await runtime.nextProcess("first", [producer!]);
  cloud.takeCalls();

  const again = declareRecorded(cloud);
  const planned = await plan([again[1]!, again[2]!]);
  const next = declareRecorded(cloud);
  await runtime.nextProcess("second", [next[1]!, next[2]!]);

  expect(reader).toBeDefined();
  expect(cloud.takeCalls()).toEqual([
    ["create", { name: "reader", Secret: "private-token-producer" }],
  ]);
  expectHidden(planned);
});

it("says what to do when the provider does not return a sensitive output again", async () => {
  await runtime.nextProcess("first", [declareRecorded(cloud)[1]!]);
  cloud.hooks.hidesToken = true;

  const [, producer, reader] = declareRecorded(cloud);
  await expect(
    runtime.nextProcess("second", [producer!, reader!]),
  ).rejects.toThrow(
    /State has only a hash of Token of test:item:producer.*--replace test:item:producer/,
  );
});

it("removes a value that the provider repeats in an error", async () => {
  await runtime.nextProcess("create", [app()]);
  cloud.hooks.afterUpdate = () => {
    throw Object.assign(new Error("Bad private-new for private-key"), {
      body: { rejected: ["private-new"] },
    });
  };

  await expect(
    runtime.nextProcess("update", [app({ Secret: "private-new" })]),
  ).rejects.toThrow("Bad <hidden> for <hidden>");

  expectHidden();
});

it("continues an interrupted update in a process without the values", async () => {
  await runtime.nextProcess("create", [app()]);
  cloud.takeCalls();
  let stopped = false;
  cloud.hooks.afterUpdate = () => {
    if (stopped) return;
    stopped = true;
    throw runtime.crash();
  };
  const change = { Secret: "private-new" };
  await expect(runtime.nextProcess("update", [app(change)])).rejects.toThrow();

  await runtime.nextProcess("update", [app(change)]);

  expect(cloud.takeCalls()).toEqual([
    ["update", "app", change, expect.anything()],
    ["update", "app", change, expect.anything()],
  ]);
  await runtime.nextProcess("same", [app(change)]);
  expect(cloud.takeCalls()).toEqual([]);
  expectHidden();
});

it("finds the resource of an interrupted create by a value from the code", async () => {
  cloud.hooks.afterCreate = () => {
    throw runtime.crash();
  };
  await expect(runtime.nextProcess("create", [found()])).rejects.toThrow();
  await runtime.abandon("create");
  cloud.hooks.afterCreate = undefined;
  cloud.takeCalls();

  // The lookup needs the value that the create used.
  await expect(
    runtime.nextProcess("changed", [found({ Secret: "private-new" })]),
  ).rejects.toThrow(
    "state has only a hash of Secret, and its value is not in the code. Set Secret in the code to the value that the create used",
  );
  expect(cloud.takeCalls()).toEqual([]);

  await runtime.nextProcess("recover", [found()]);
  expect(cloud.takeCalls()).toEqual([["find", "app"]]);
  expect(cloud.live.size).toBe(1);
  expectHidden();
});

it("deletes a resource whose values are in neither the code nor the process", async () => {
  await runtime.nextProcess("create", [app()]);
  cloud.takeCalls();

  await runtime.nextProcess("remove", []);

  expect(cloud.takeCalls()).toEqual([
    [
      "delete",
      "app",
      { name: "app", Size: 1, Env: { KEY: undefined, MODE: undefined } },
    ],
  ]);
  expectHidden();
});
