import { resource } from "@notation/resource";
import * as v from "valibot";
import { expect, it } from "vitest";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

it("doesn't replace a resource for an outside change that rejectReplace refuses", async () => {
  let live: Record<string, unknown> = {};
  const calls: string[] = [];
  const Network = resource<any>({
    type: "test/net/Network",
    provider: "test",
    deletes: false,
  })
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        value: v.string(),
      },
      range: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        rejectReplace: () => "Declare another network.",
        value: v.string(),
      },
      note: { propertyType: "param", presence: "optional", value: v.string() },
    } as any)
    .defineOperations({
      create: async (params: any) => {
        calls.push("create");
        live = params;
      },
      read: async () => live,
      update: async () => void calls.push("update"),
      delete: async () => void calls.push("delete"),
    } as any) as any;
  const runtime = createRuntime({
    registry: createResourceRegistry([Network]),
    driftDetection: true,
  } as any);
  const deploy = (id: string) =>
    runtime.deploy(id, [
      new Network("main", { config: { name: "a", range: "10.0.0.0/16" } }),
    ]);

  await deploy("first");
  live = { ...live, range: "10.1.0.0/16" };
  await expect(deploy("second")).rejects.toThrow(
    /range was changed outside deploy\..* Declare another network\./,
  );
  expect(calls).toEqual(["create"]);

  live = { ...live, range: "10.0.0.0/16" };
  await deploy("third");
  expect(calls).toEqual(["create"]);
});
