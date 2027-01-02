import { resource, ResourceNotFoundError } from "@notation/resource";
import * as v from "valibot";
import { beforeEach, expect, it } from "vitest";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

// An update replaces the whole resource, and can only keep what someone else
// has set if it knows which settings came from the code.

let live: Record<string, unknown> | undefined;
let failure: Error | undefined;
let received: { patch: any; recorded: any }[];

beforeEach(() => {
  live = undefined;
  failure = undefined;
  received = [];
});

const optional = { propertyType: "param", presence: "optional" };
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
    title: { ...optional, value: v.string() },
    limit: { ...optional, value: v.string() },
    password: {
      ...optional,
      sensitive: true,
      returnedByRead: false,
      value: v.string(),
    },
  } as any)
  .defineOperations({
    create: async (params: any) => {
      live = params;
    },
    read: async ({ name }: any) => {
      if (!live) throw new ResourceNotFoundError(name);
      const { password: _, ...found } = live;
      return found;
    },
    update: async (
      _key: any,
      patch: any,
      params: any,
      _state: any,
      _context: any,
      recorded: any,
    ) => {
      received.push({ patch, recorded });
      if (failure) throw failure;
      live = { ...params };
    },
    delete: async () => {
      live = undefined;
    },
  } as any) as any;

const registry = createResourceRegistry([Rule]);
const declare = (config: object) => [
  new Rule("rule", { config: { name: "a", ...config } }),
];

it("tells an update which params the code had after an update that failed", async () => {
  const runtime = createRuntime({ registry, maxOperationAttempts: 1 } as any);
  await runtime.deploy("first", declare({ title: "one" }));
  live!.limit = "theirs";
  failure = new Error("refused");
  await runtime
    .deploy("second", declare({ title: "one", limit: "ours" }))
    .catch(() => {});
  failure = undefined;
  await runtime.deploy("third", declare({ title: "one" }));

  const { patch, recorded } = received.at(-1)!;
  // The patch looks as if the code had the limit.
  expect(patch).toHaveProperty("limit", undefined);
  expect(recorded).toEqual({ name: "a", title: "one" });
});

it("has a limit that the code had", async () => {
  const runtime = createRuntime({ registry } as any);
  await runtime.deploy("first", declare({ limit: "ours" }));
  await runtime.deploy("second", declare({}));

  expect(received.at(-1)!.recorded).toEqual({ name: "a", limit: "ours" });
});

it("names a sensitive param without its value or its hash", async () => {
  const runtime = createRuntime({ registry } as any);
  await runtime.deploy("first", declare({ title: "one", password: "s3cret" }));
  await runtime.deploy("second", declare({ title: "two", password: "s3cret" }));

  const { recorded } = received.at(-1)!;
  expect(Object.keys(recorded)).toContain("password");
  expect(recorded.password).toBeUndefined();
  expect(recorded.title).toBe("one");
});
