import * as v from "valibot";
import { beforeEach, describe, expect, it } from "vitest";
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

describe("a setting that a delete keeps", () => {
  const settingOf = (remove: () => void) => {
    const live = { Value: "original" };
    const Setting = resource<{
      Key: { Name: string };
      CreateParams: { Name: string; Value: string };
      UpdateParams: { Value: string };
      ReadResult: {};
    }>({ type: "test/example/Setting", provider: "test", deletes: false })
      .defineSchema({
        Name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          immutable: true,
          value: v.string(),
        },
        Value: {
          presence: "required",
          propertyType: "param",
          value: v.string(),
        },
      })
      .defineOperations({
        create: async ({ Value }) => {
          live.Value = Value;
        },
        read: async (key) => ({ ...key, ...live }),
        update: async (_key, _patch, { Value }) => {
          live.Value = Value;
        },
        delete: async () => {
          remove();
        },
      });
    const run = () =>
      runLifecycle(
        Setting,
        "ne2e-setting",
        (prefix) => ({
          config: { Name: prefix, Value: "one" },
          changed: { Name: prefix, Value: "two" },
          keptOnDelete: true,
        }),
        100,
      );
    return { live, run };
  };

  it("passes if destroy leaves the last value", async () => {
    const { live, run } = settingOf(() => {});
    await run();
    expect(live.Value).toBe("two");
  });

  it("fails if destroy changes the value", async () => {
    const { live, run } = settingOf(() => {
      live.Value = "default";
    });
    await expect(run()).rejects.toThrow("Cleanup failed");
  });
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

it("waits for the create lag before it deploys again", async () => {
  let stored: { Name: string; Size: number } | undefined;
  let createdAt = 0;
  let reads = 0;
  let creates = 0;
  const Lagging = resource<{
    Key: { Name: string };
    CreateParams: { Name: string; Size: number };
    UpdateParams: { Size: number };
    ReadResult: {};
  }>({
    type: "test/example/Lagging",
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
      Size: { presence: "required", propertyType: "param", value: v.number() },
    })
    .defineOperations({
      create: async (params) => {
        creates++;
        createdAt = Date.now();
        stored = { ...params };
      },
      // The read after the create and the test's own read find the resource.
      // Later reads miss it until the lag is over.
      read: async () => {
        const lagging = ++reads > 2 && Date.now() - createdAt < 300;
        if (!stored || lagging) throw new ResourceNotFoundError("Missing");
        return stored;
      },
      update: async (key, _patch, params) => {
        stored = { Name: key.Name, Size: params.Size };
      },
      delete: async () => {
        stored = undefined;
      },
    });
  await runLifecycle(
    Lagging,
    "ne2e-lagging",
    (prefix) => ({
      config: { Name: prefix, Size: 1 },
      changed: { Name: prefix, Size: 2 },
      createLag: 0.4,
      recreate: false,
    }),
    100,
  );
  expect(creates).toBe(1);
});

describe("a resource that refuses to be replaced", () => {
  let stored: string | undefined;
  const writes: string[] = [];
  const declare = (refuses: boolean) =>
    resource<{
      Key: { Name: string };
      CreateParams: { Name: string };
      UpdateParams: {};
      ReadResult: {};
    }>({
      type: "test/example/Kept",
      provider: "test",
      deletes: "data",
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
          writes.push(`create ${Name}`);
          stored = Name;
        },
        read: async ({ Name }) => {
          if (stored !== Name) throw new ResourceNotFoundError("Missing");
          return { Name };
        },
        delete: async ({ Name }) => {
          writes.push(`delete ${Name}`);
          stored = undefined;
        },
        rejectChange: (_previous, _desired, { replace }) =>
          refuses && replace ? "Declare another one" : undefined,
      });
  const run = (refuses: boolean) =>
    runLifecycle(
      declare(refuses),
      "ne2e-kept",
      (prefix) => ({
        config: { Name: prefix },
        changed: { Name: prefix + "-changed" },
        refusesReplace: "Declare another one",
      }),
      100,
    );
  beforeEach(() => void writes.splice(0));

  it("keeps it, and recreates it with the first config", async () => {
    await run(true);
    expect(writes).toEqual([
      "create ne2e-kept",
      "delete ne2e-kept",
      "create ne2e-kept",
      "delete ne2e-kept",
    ]);
  });

  it("fails if deploy replaces it", async () => {
    await expect(run(false)).rejects.toThrow();
    expect(stored).toBeUndefined();
  });
});
