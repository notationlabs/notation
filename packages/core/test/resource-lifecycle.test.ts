import * as v from "valibot";
import { expect, it } from "vitest";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { runLifecycle } from "./resource-lifecycle";

it("replaces a resource without an update and checks both keys after destroy", async () => {
  const names = new Set<string>();
  const checked: string[] = [];
  const Named = resource<{
    Key: { Name: string };
    CreateParams: { Name: string };
    UpdateParams: {};
    ReadResult: {};
  }>({
    type: "test/example/Named",
    provider: "test",
    deletes: false,
    requireCreateResult: true,
  })
    .defineSchema({
      Name: {
        presence: "required",
        propertyType: "param",
        primaryKey: true,
        immutable: true,
        value: v.string(),
      },
    })
    .defineOperations({
      create: async ({ Name }) => {
        names.add(Name);
      },
      read: async ({ Name }) => {
        if (names.has(Name)) return { Name };
        if (!names.size) checked.push(Name);
        throw new ResourceNotFoundError("Missing name");
      },
      delete: async ({ Name }) => {
        names.delete(Name);
      },
    });
  await runLifecycle(
    Named,
    "ne2e-name",
    (prefix) => ({
      config: { Name: prefix },
      changed: { Name: prefix + "-changed" },
      recreate: false,
    }),
    100,
  );
  expect([...names]).toEqual([]);
  expect(checked.sort()).toEqual(["ne2e-name", "ne2e-name-changed"]);
});
