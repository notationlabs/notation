import {
  isLateState,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import * as v from "valibot";
import { beforeEach, expect, it } from "vitest";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

// An update must be able to tell that its state can have settings of someone
// else. It would take them for settings that the code has just removed.

let live: Record<string, unknown> | undefined;
let failing: "read" | "update" | "delete" | undefined;
let states: any[];

beforeEach(() => {
  live = undefined;
  failing = undefined;
  states = [];
});

const Rule = resource<any>({
  type: "test/access/Rule",
  provider: "test",
  deletes: false,
})
  .defineSchema({
    name: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.string(),
    },
    limit: {
      propertyType: "param",
      presence: "optional",
      default: "",
      value: v.string(),
    },
    password: {
      propertyType: "param",
      presence: "optional",
      sensitive: true,
      returnedByRead: false,
      value: v.string(),
    },
    filledIn: {
      propertyType: "param",
      presence: "optional",
      value: v.string(),
    },
    revision: {
      propertyType: "computed",
      presence: "required",
      value: v.string(),
    },
  } as any)
  .defineOperations({
    create: async (params: any) => {
      live = { limit: "", ...params, filledIn: "by provider", revision: "r1" };
    },
    read: async ({ name }: any) => {
      if (failing === "read") throw new Error("unreadable");
      if (!live) throw new ResourceNotFoundError(name);
      const { password: _, ...found } = live;
      return found;
    },
    update: async (_key: any, _patch: any, params: any, state: any) => {
      states.push(state);
      if (failing === "update") throw new Error("refused");
      live = { limit: "", ...params, filledIn: "by provider", revision: "r3" };
    },
    delete: async () => {
      if (failing === "delete") throw new Error("refused");
      live = undefined;
    },
  } as any) as any;

const registry = createResourceRegistry([Rule]);
const declare = (config: object = {}) => [
  new Rule("rule", { config: { name: "a", password: "s3cret", ...config } }),
];
const options = { registry, approval: "all", maxOperationAttempts: 1 };

it("doesn't mark the state after an ordinary write", async () => {
  const runtime = createRuntime(options as any);
  await runtime.deploy("first", declare({ limit: "ours" }));
  await runtime.deploy("second", declare());

  expect(isLateState(states[0])).toBe(false);
  expect(states[0]).toMatchObject({ limit: "ours" });
});

it.each(["read", "delete"] as const)(
  "marks the state after a %s that failed, until a write has finished",
  async (operation) => {
    const runtime = createRuntime({
      ...options,
      driftDetection: true,
    } as any);
    if (operation === "delete") await runtime.deploy("first", declare());
    failing = operation;
    await runtime
      .deploy("second", operation === "delete" ? [] : declare())
      .catch(() => {});
    failing = undefined;
    Object.assign(live!, { limit: "theirs", revision: "r2" });

    await runtime.deploy("third", declare());
    expect(isLateState(states[0])).toBe(true);
    // The rest is what an update always gets.
    expect(states[0]).toMatchObject({
      limit: "theirs",
      filledIn: "by provider",
    });
    const record = (await runtime.state.values())[0]!;
    expect(record.output).toMatchObject({ filledIn: "by provider" });
    expect(JSON.stringify(record)).not.toContain("s3cret");
    expect(record.hasLateOutput).toBeUndefined();

    await runtime.deploy("fourth", declare({ limit: "ours" }));
    expect(isLateState(states[1])).toBe(false);
  },
);

it("keeps the mark while an update fails, and in a later deploy", async () => {
  const runtime = createRuntime(options as any);
  failing = "read";
  await runtime.deploy("first", declare()).catch(() => {});
  failing = undefined;
  await runtime.deploy("second", declare());
  await runtime.deploy("third", declare());
  expect(states).toEqual([]);

  failing = "update";
  await runtime.deploy("fourth", declare({ limit: "ours" })).catch(() => {});
  failing = undefined;
  await runtime.deploy("fifth", declare());
  expect(states.map(isLateState)).toEqual([true, true]);
});
