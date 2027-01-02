import { resource, ResourceNotFoundError } from "@notation/resource";
import * as v from "valibot";
import { beforeEach, expect, it } from "vitest";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

// The record must not take over what someone else has set. An update would take
// it for a setting that the code has just removed.

let live: Record<string, unknown> | undefined;
let failing: "read" | "delete" | undefined;
let states: unknown[];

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
    revision: {
      propertyType: "computed",
      presence: "required",
      value: v.string(),
    },
  } as any)
  .defineOperations({
    create: async (params: any) => {
      live = { limit: "", ...params, revision: "r1" };
    },
    read: async ({ name }: any) => {
      if (failing === "read") throw new Error("unreadable");
      if (!live) throw new ResourceNotFoundError(name);
      return live;
    },
    update: async (_key: any, _patch: any, params: any, state: any) => {
      states.push(state);
      live = { limit: "", ...params, revision: "r3" };
    },
    delete: async () => {
      if (failing === "delete") throw new Error("refused");
      live = undefined;
    },
  } as any) as any;

const registry = createResourceRegistry([Rule]);
const declare = () => [new Rule("rule", { config: { name: "a" } })];

it.each(["read", "delete"] as const)(
  "keeps what deploy sent after a %s that failed, and still repairs drift",
  async (operation) => {
    const runtime = createRuntime({
      registry,
      approval: "all",
      driftDetection: true,
      maxOperationAttempts: 1,
    } as any);
    if (operation === "delete") await runtime.deploy("first", declare());
    failing = operation;
    await runtime
      .deploy("second", operation === "delete" ? [] : declare())
      .catch(() => {});
    failing = undefined;
    Object.assign(live!, { limit: "theirs", revision: "r2" });

    await runtime.deploy("third", declare());

    expect(states).toHaveLength(1);
    expect(states[0]).toMatchObject({ name: "a", revision: "r2" });
    expect((states[0] as any).limit || undefined).toBeUndefined();
    expect(live).toMatchObject({ limit: "" });
  },
);
