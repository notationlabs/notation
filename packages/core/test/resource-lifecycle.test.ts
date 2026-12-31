import * as v from "valibot";
import { expect, it } from "vitest";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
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

it("repeats a pending update and delete with their context and the generated name", async () => {
  let stored: { Name: string; Size: number } | undefined;
  const writes: string[] = [];
  const pending = () =>
    new ResourceOperationPendingError("Waiting", {
      retryAfterMs: 1,
      callbackContext: { sent: true },
    });
  const Sized = resource<{
    Key: { Name: string };
    CreateParams: { Name: string; Size: number };
    UpdateParams: { Size: number };
    ReadResult: {};
  }>({
    type: "test/example/Sized",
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
        physicalName: { maxLength: 64 },
        value: v.string(),
      },
      Size: { presence: "required", propertyType: "param", value: v.number() },
    })
    .defineOperations({
      create: async (params) => {
        writes.push(`create ${params.Size}`);
        stored = { Name: params.Name, Size: params.Size };
      },
      read: async () => {
        if (!stored) throw new ResourceNotFoundError("Missing");
        return stored;
      },
      update: async (key, _patch, params, _state, context) => {
        if (context?.sent) return;
        expect(params).toMatchObject(key);
        writes.push(`update ${params.Size}`);
        stored = { Name: key.Name, Size: params.Size };
        throw pending();
      },
      delete: async (_key, _state, context) => {
        if (context?.sent) return;
        writes.push("delete");
        stored = undefined;
        throw pending();
      },
    });
  await runLifecycle(
    Sized,
    "ne2e-sized",
    () => ({
      config: { Size: 1 },
      changed: { Size: 2 },
      drift: { Size: 3 },
    }),
    100,
  );
  expect(writes).toEqual([
    "create 1",
    "update 2",
    "update 3",
    "update 2",
    "delete",
    "create 2",
    "delete",
  ]);
});
