import {
  resource,
  ResourceOperationPendingError,
  UNKNOWN_AFTER_APPLY,
} from "@notation/resource";
import {
  providerSession,
  type ProviderRequest,
} from "src/orchestrator/serve-providers";
import * as v from "valibot";
import { expect, it, vi } from "vitest";

const Host = resource<{
  Key: { Name: string };
  CreateParams: { Name: string; Rooms?: string[]; Floors?: number };
  UpdateParams: { Rooms?: string[]; Floors?: number };
  ReadResult: { Name: string; Rooms?: string[]; Floors?: number };
}>({ deletes: false, type: "test/host/Host", provider: "test" })
  .defineSchema({
    Name: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.string(),
    },
    Rooms: {
      propertyType: "param",
      presence: "optional",
      value: v.array(v.string()),
    },
    Floors: { propertyType: "param", presence: "optional", value: v.number() },
  })
  .defineOperations({
    publicUrls: ({ output }) => [`https://${output.Name}.example.org`],
    create: async () => {},
    update: async () => {},
    delete: async () => {},
    read: async () => ({ Name: "host", Rooms: ["a"], Floors: 9 }),
    rejectChange: (previous, desired) =>
      previous.Rooms && !desired?.Rooms ? "This deletes the rooms" : undefined,
  });

const host = new Host("host", { config: { Name: "host" } });
const change = {
  op: "change",
  previous: {
    id: host.id,
    type: "test/host/Host",
    provider: "test",
    group: null,
    config: { Name: "host" },
    params: { Name: "host", Rooms: ["a"] },
    output: { Name: "host", Rooms: ["a"] },
    dependsOn: [],
    lastOperation: "create",
    lastOperationAt: "2026-01-01T00:00:00.000Z",
  },
  params: { Name: "host" },
  requested: false,
  override: false,
  partial: true,
  drift: false,
};
const session = () =>
  providerSession([host as never], { app: "shop", stage: "prod" }, "plan");

it("forwards a wait from a TypeScript provider before retrying", async () => {
  const pending = new Host("pending", { config: { Name: "pending" } });
  const create = vi.spyOn(pending, "create").mockRejectedValueOnce(
    new ResourceOperationPendingError("Waiting for the host", {
      retryAfterMs: 1,
      cause: new Error("no capacity"),
      advice: "Check the quota.",
    }),
  );
  const notices: unknown[] = [];
  const ask = providerSession(
    [pending as never],
    { app: "shop", stage: "prod" },
    "apply",
    (line) => {
      notices.push(JSON.parse(line).notice);
    },
  );
  const params = { Name: "pending" };
  await ask({
    op: "create",
    instance: {
      id: pending.id,
      type: pending.type,
      config: params,
      params,
      outputs: {},
    },
  });
  expect(create).toHaveBeenCalledTimes(2);
  expect(notices).toEqual([
    expect.objectContaining({
      event: "reconciler.operation.waiting",
      resourceId: pending.id,
      operation: "create",
      message: "Waiting for the host",
      cause: "no capacity",
      advice: "Check the quota.",
      attempt: 1,
    }),
  ]);
});

it("reports a provider's deletion loss and public URLs to the Blood engine", async () => {
  const ask = session();
  const params = { Name: "host" };
  await expect(ask({ op: "loss", type: host.type, params })).resolves.toEqual({
    deletes: false,
  });
  await expect(
    ask({ op: "urls", id: host.id, params, output: { Name: "saved" } }),
  ).resolves.toEqual({ urls: ["https://saved.example.org"] });
});

it("checks a change of a cycle's placeholder in a plan, which has all its params", async () => {
  await expect(
    session()({ ...change, mayKeep: true } as unknown as ProviderRequest),
  ).rejects.toThrow("This deletes the rooms");
});

it("doesn't check it in the first pass of a deploy, which leaves out params", async () => {
  await expect(
    session()({ ...change, mayKeep: false } as unknown as ProviderRequest),
  ).resolves.toMatchObject({ decision: "update" });
});

it.each([
  {
    rooms: ["b"],
    expected: { decision: "update", diff: { updated: { Rooms: { 0: "b" } } } },
  },
  {
    // Deploy repairs the drift if the rooms turn out to stay the same.
    rooms: UNKNOWN_AFTER_APPLY,
    expected: {
      decision: "drift-update",
      diff: { updated: { Rooms: UNKNOWN_AFTER_APPLY, Floors: 1 } },
    },
  },
])(
  "shows drift of a cycle's placeholder only if deploy may repair it: $expected.decision",
  async ({ rooms, expected }) => {
    const { previous } = change;
    const planned = await session()({
      ...change,
      previous: { ...previous, params: { ...previous.params, Floors: 1 } },
      params: { Name: "host", Rooms: rooms, Floors: 1 },
      mayKeep: true,
      drift: true,
    } as unknown as ProviderRequest);
    expect(planned).toMatchObject(expected);
    expect(planned).toHaveProperty("diff.updated", expected.diff.updated);
  },
);
