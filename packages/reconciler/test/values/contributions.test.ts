import * as v from "valibot";
import { resource, mergeContributions } from "../helpers/resources";
import { describe, expect, it } from "vitest";
import { createRuntime } from "../helpers/deployment-runtime";

describe("contributions and output refs", () => {
  it("deploys a contributor first and fills in its output refs", async () => {
    const created: Record<string, unknown>[] = [];
    const Queue = resource({
      type: "test/durable/queue",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
        },
        arn: {
          presence: "required",
          propertyType: "computed",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          created.push(params);
          return { arn: `arn:${params.name}` } as any;
        },
        delete: async () => undefined,
      });
    const Fn = resource({
      type: "test/durable/function",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
        },
        env: {
          value: v.record(v.string(), v.string()),
          presence: "optional",
          propertyType: "param",
          collect: mergeContributions,
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          created.push(params);
        },
        delete: async () => undefined,
      });
    // Listed before the queue, so only the implied edge orders the deploy.
    const fn = new Fn("fn", { config: { name: "f" } as any });
    const queue = new Queue("queue", { config: { name: "orders" } as any });
    fn.contribute({ env: { QUEUE: (queue as any).outputRef("arn") } } as any);
    const runtime = createRuntime([fn, queue], "contributions");

    await runtime.run("contributions-execution");
    expect(created).toEqual([
      { name: "orders" },
      { name: "f", env: { QUEUE: "arn:orders" } },
    ]);
    expect(await runtime.state.get("fn")).toMatchObject({
      params: { name: "f", env: { QUEUE: "arn:orders" } },
      dependsOn: ["queue"],
    });
    runtime.close();
  });

  it("deploys the deps of a function contribution first and runs it with their outputs", async () => {
    const created: Record<string, unknown>[] = [];
    const Queue = resource({
      type: "test/durable/queue",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
        },
        arn: {
          presence: "required",
          propertyType: "computed",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          created.push(params);
          return { arn: `arn:${params.name}` } as any;
        },
        delete: async () => undefined,
      });
    const Fn = resource({
      type: "test/durable/function",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
        },
        env: {
          value: v.record(v.string(), v.string()),
          presence: "optional",
          propertyType: "param",
          collect: mergeContributions,
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          created.push(params);
        },
        delete: async () => undefined,
      });
    // Listed before the queue, so only the declared deps order the deploy.
    const fn = new Fn("fn", { config: { name: "f" } as any });
    const queue = new Queue("queue", { config: { name: "orders" } as any });
    fn.contribute(
      ({ deps }) => ({ env: { QUEUE: `${(deps.queue.output as any).arn}/*` } }),
      { deps: { queue } },
    );
    const runtime = createRuntime([fn, queue], "function-contributions");

    await runtime.run("function-contributions-execution");
    expect(created).toEqual([
      { name: "orders" },
      { name: "f", env: { QUEUE: "arn:orders/*" } },
    ]);
    expect(await runtime.state.get("fn")).toMatchObject({
      params: { name: "f", env: { QUEUE: "arn:orders/*" } },
      dependsOn: ["queue"],
    });
    runtime.close();
  });
});
