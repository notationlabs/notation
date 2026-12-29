import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { resource, mergeContributions } from "../helpers/resources";
import { createRuntime } from "../helpers/deployment-runtime";

describe("__proto__ config keys (#339)", () => {
  it("preserves a __proto__ key in config during deploy and plans no change on a second deploy", async () => {
    const created: Record<string, unknown>[] = [];
    const updated: Record<string, unknown>[] = [];
    const tags = JSON.parse(
      '{ "team": "a", "__proto__": "b", "constructor": "c" }',
    ) as Record<string, string>;

    const Tagged = resource<{
      Key: { Name: string };
      CreateParams: { Name: string; Tags: Record<string, string> };
      UpdateParams: { Name: string; Tags: Record<string, string> };
      ReadResult: { Name: string; Tags: Record<string, string> };
    }>({ type: "test/values/proto-tags", deletes: false, provider: "test" })
      .defineSchema({
        Name: {
          propertyType: "param",
          presence: "required",
          primaryKey: true,
          value: v.string(),
        },
        Tags: {
          propertyType: "param",
          presence: "required",
          value: v.record(v.string(), v.string()),
        },
      })
      .defineOperations({
        create: async (params) => {
          created.push(params);
        },
        update: async (_key, params) => {
          updated.push(params);
        },
        read: async (key) => ({
          Name: key.Name,
          Tags: JSON.parse(
            '{ "team": "a", "__proto__": "b", "constructor": "c" }',
          ),
        }),
        delete: async () => undefined,
      });

    const resources = [
      new Tagged("tagged", { config: { Name: "db", Tags: tags } }),
    ];
    const runtime = createRuntime(resources, "proto-key");

    await runtime.run("proto-key-deploy-1");

    expect(created).toHaveLength(1);
    const sentTags = created[0]!.Tags as Record<string, string>;
    expect(Object.hasOwn(sentTags, "__proto__")).toBe(true);
    expect(sentTags["__proto__"]).toBe("b");
    expect(sentTags.team).toBe("a");
    expect(sentTags.constructor).toBe("c");

    // Second deploy with the same config should plan no change.
    resources.splice(
      0,
      1,
      new Tagged("tagged", {
        config: {
          Name: "db",
          Tags: JSON.parse(
            '{ "team": "a", "__proto__": "b", "constructor": "c" }',
          ),
        },
      }),
    );
    await runtime.run("proto-key-deploy-2");
    expect(created).toHaveLength(1);
    expect(updated).toHaveLength(0);

    runtime.close();
  });

  it("preserves a __proto__ key merged through contributions", async () => {
    const created: Record<string, unknown>[] = [];
    const Collected = resource<{
      Key: { Name: string };
      CreateParams: { Name: string; Tags: Record<string, string> };
      UpdateParams: { Name: string; Tags: Record<string, string> };
      ReadResult: { Name: string; Tags: Record<string, string> };
    }>({ type: "test/values/proto-contrib", deletes: false, provider: "test" })
      .defineSchema({
        Name: {
          propertyType: "param",
          presence: "required",
          primaryKey: true,
          value: v.string(),
        },
        Tags: {
          propertyType: "param",
          presence: "required",
          value: v.record(v.string(), v.string()),
          collect: mergeContributions,
        },
      })
      .defineOperations({
        create: async (params) => {
          created.push(params);
        },
        delete: async () => undefined,
      });

    const res = new Collected("collected", {
      config: { Name: "db", Tags: { team: "a" } },
    });
    res.contribute({
      Tags: JSON.parse('{ "__proto__": "b", "constructor": "c" }'),
    });

    const runtime = createRuntime([res], "proto-contrib");
    await runtime.run("proto-contrib-deploy");

    expect(created).toHaveLength(1);
    const sentTags = created[0]!.Tags as Record<string, string>;
    expect(Object.hasOwn(sentTags, "__proto__")).toBe(true);
    expect(sentTags["__proto__"]).toBe("b");
    expect(sentTags.team).toBe("a");
    expect(sentTags.constructor).toBe("c");

    runtime.close();
  });
});
