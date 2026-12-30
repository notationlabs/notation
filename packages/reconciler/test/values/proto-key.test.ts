import * as v from "valibot";
import { isCredentialMarker } from "@notation/resource";
import { describe, expect, it } from "vitest";
import { createPlan } from "../../src/planner";
import { createRuntime } from "../helpers/in-memory-runtime";
import {
  mergeContributions,
  resource,
  type BaseResource,
} from "../helpers/resources";

type Tags = Record<string, string>;

/** Tags with an own key `__proto__`, which an object literal can't have. */
const tagsOf = (text: string): Tags => JSON.parse(text);

function defineTagged() {
  /** The tags that each call to the provider received, as JSON. */
  const sent: string[] = [];
  let stored: Tags = {};
  const put = (tags: Tags) => {
    sent.push(JSON.stringify(tags));
    stored = tags;
  };
  const Tagged = resource<{
    Key: { name: string };
    CreateParams: { name: string; tags?: Tags };
    UpdateParams: { tags?: Tags };
    ReadResult: {};
  }>({ type: "test/values/Tagged", deletes: false, provider: "test" })
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      tags: {
        propertyType: "param",
        presence: "optional",
        value: v.record(v.string(), v.string()),
        collect: mergeContributions,
      },
    } as const)
    .defineOperations({
      create: async (params) => put(params.tags!),
      read: async (key) => ({ ...key, tags: stored }),
      update: async (_key, _patch, params) => put(params.tags!),
      delete: async () => undefined,
    });
  return { Tagged, sent };
}

describe("a config key called __proto__", () => {
  it.each(["config", "a contribution"])(
    "reaches the provider from %s, and a second deploy plans no change",
    async (from) => {
      const { Tagged, sent } = defineTagged();
      const declare = (text: string): BaseResource[] => {
        const tags = tagsOf(text);
        const tagged = new Tagged("tagged", {
          config: { name: "t", ...(from === "config" ? { tags } : {}) },
        });
        if (from !== "config") tagged.contribute({ tags });
        return [tagged];
      };
      const runtime = createRuntime();
      const planOf = async (text: string) => {
        const { nodes } = await createPlan({
          app: "app",
          stage: "test",
          resources: declare(text),
          state: runtime.state,
        });
        return nodes[0]!;
      };
      const first = '{"__proto__":"b","constructor":"c","team":"a"}';
      const changed = '{"__proto__":"z","constructor":"c","team":"a"}';
      const removed = '{"constructor":"c","team":"a"}';

      await runtime.deploy("first", declare(first));
      expect(sent).toEqual([first]);
      expect((await planOf(first)).decision).toBe("noop");
      await runtime.deploy("second", declare(first));
      expect(sent).toEqual([first]);

      expect((await planOf(changed)).decision).toBe("update");
      await runtime.deploy("third", declare(changed));
      await runtime.deploy("fourth", declare(removed));
      await runtime.deploy("fifth", declare(first));
      expect(sent).toEqual([first, changed, removed, first]);
      runtime.close();
    },
  );

  it("reaches the provider with the value of a credential", async () => {
    const received: string[] = [];
    const Token = resource<{
      Key: { id: string };
      CreateParams: {};
      UpdateParams: {};
      ReadResult: {};
    }>({ type: "test/values/Token", deletes: false, provider: "test" })
      .defineSchema({
        id: {
          propertyType: "computed",
          presence: "required",
          primaryKey: true,
          value: v.string(),
        },
        Value: { propertyType: "credential", value: v.string() },
      } as const)
      .defineOperations({
        create: async () => ({ id: "1", Value: "token-value" }),
        delete: async () => undefined,
      });
    const Taker = resource<{
      Key: { name: string };
      CreateParams: { name: string; Secrets: Tags };
      UpdateParams: { Secrets: Tags };
      ReadResult: {};
    }>({ type: "test/values/Taker", deletes: false, provider: "test" })
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          immutable: true,
          primaryKey: true,
          value: v.string(),
        },
        Secrets: {
          propertyType: "param",
          presence: "required",
          sensitive: true,
          value: v.record(v.string(), v.string()),
        },
      } as const)
      .defineOperations({
        create: async ({ Secrets }) => {
          received.push(JSON.stringify(Secrets));
        },
        update: async (_key, _patch, { Secrets }) => {
          received.push(JSON.stringify(Secrets));
        },
        delete: async () => undefined,
      });
    const declare = (): BaseResource[] => {
      const token = new Token("token", { config: {} });
      return [
        token,
        new Taker("taker", {
          config: {
            name: "t",
            Secrets: { ["__proto__"]: token.credentials.Value },
          },
        }),
      ];
    };
    const runtime = createRuntime();

    await runtime.deploy("first", declare());
    await runtime.deploy("second", declare());

    expect(received).toEqual(['{"__proto__":"token-value"}']);
    const { Secrets } = (await runtime.state.get("taker"))!.params as {
      Secrets: Record<string, unknown>;
    };
    expect(Object.keys(Secrets)).toEqual(["__proto__"]);
    expect(isCredentialMarker(Secrets["__proto__"])).toBe(true);
    runtime.close();
  });
});
