import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type BaseResource,
  type ResourceType,
} from "../helpers/resources";
import { describe, expect, it } from "vitest";
import { createRuntime } from "../helpers/deployment-runtime";

describe("investigation: cascade through a retired instance whose edge code reversed", () => {
  it("creates both resources when D's edge to Y is reversed and both are replaced", async () => {
    const live = new Map<string, any>();
    const calls: string[] = [];
    const ops = (blocks: boolean) => ({
      create: async (params: any) => {
        if (params.parent && !live.has(params.parent)) {
          throw new Error(
            `create ${params.name}: ${params.parent} does not exist`,
          );
        }
        live.set(params.name, { ...params, blocks });
        calls.push(`create ${params.name}`);
      },
      read: async (key: any) => {
        const found = live.get(key.name);
        if (!found) throw new ResourceNotFoundError(`${key.name} not found`);
        const { blocks: _, ...params } = found;
        return params;
      },
      update: async (_key: any, _patch: any, params: any) => {
        live.set(params.name, { ...params, blocks });
        calls.push(`update ${params.name}`);
      },
      delete: async (key: any) => {
        const users = [...live.values()].filter(
          (u) => u.blocks && u.parent === key.name,
        );
        if (users.length) {
          throw new Error(
            `${key.name} is in use by ${users.map((u) => u.name)}`,
          );
        }
        live.delete(key.name);
        calls.push(`delete ${key.name}`);
      },
    });
    const schema = (generated: boolean) =>
      ({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
          ...(generated ? { physicalName: { maxLength: 64 } } : {}),
        },
        path: {
          presence: "required",
          propertyType: "param",
          immutable: true,
          value: v.string(),
        },
        parent: {
          presence: "optional",
          propertyType: "param",
          value: v.string(),
        },
      }) as any;
    const yType = "test/investigate/y" as ResourceType;
    const dType = "test/investigate/d" as ResourceType;
    // Y is replaced delete-first; D create-first, and D blocks Y's delete.
    const Y = resource({ type: yType, deletes: false, provider: "test" })
      .defineSchema(schema(false))
      .defineOperations(ops(false) as any);
    const D = resource({
      type: dType,
      deletes: false,
      provider: "test",
      blocksDeleteOf: [yType],
    })
      .defineSchema(schema(true))
      .defineOperations(ops(true) as any);
    const withParent = (C: any) =>
      C.requireDependencies().deriveParams(({ deps }: any) => ({
        parent: deps.parent.output.name,
      }));
    const YOnD = withParent(
      resource({ type: yType, deletes: false, provider: "test" })
        .defineSchema(schema(false))
        .defineOperations(ops(false) as any),
    );
    const DOnY = withParent(
      resource({
        type: dType,
        deletes: false,
        provider: "test",
        blocksDeleteOf: [yType],
      })
        .defineSchema(schema(true))
        .defineOperations(ops(true) as any),
    );

    const y1 = new Y("y", { config: { name: "y", path: "/" } as any });
    const d1 = new DOnY("d", {
      config: { path: "/" } as any,
      dependencies: { parent: y1 },
    });
    const resources: BaseResource[] = [y1, d1];
    const runtime = createRuntime(resources, "investigate-reversal");
    await runtime.run("deploy-1");

    // The code reverses the edge, and a change to `path` replaces both.
    const d2 = new D("d", { config: { path: "/new" } as any });
    const y2 = new YOnD("y", {
      config: { name: "y", path: "/new" } as any,
      dependencies: { parent: d2 },
    });
    resources.splice(0, resources.length, d2, y2);
    calls.length = 0;
    await expect(runtime.run("deploy-2")).resolves.toBeDefined();

    // d's replacement is created first, then its retired instance, which
    // uses y, is deleted before y is replaced.
    expect(calls).toEqual([
      expect.stringMatching(/^create shop--prod--d-/),
      expect.stringMatching(/^delete shop--prod--d-/),
      "delete y",
      "create y",
    ]);
    calls.length = 0;
    await runtime.run("deploy-3");
    expect(calls).toEqual([]);
    runtime.close();
  });
});
