import {
  beforeChange,
  changeSignal,
  clearSensitiveValues,
  hideSensitive,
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
    varies: false,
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

it.each(
  [
    {
      rooms: ["b"],
      expected: {
        decision: "drift-update",
        diff: { updated: { Rooms: { 0: "b" }, Floors: 1 } },
      },
    },
    {
      // Deploy may find that the rooms stay the same.
      rooms: UNKNOWN_AFTER_APPLY,
      expected: {
        decision: "drift-update",
        diff: { updated: { Rooms: UNKNOWN_AFTER_APPLY, Floors: 1 } },
      },
    },
  ].flatMap((each) => [
    { ...each, partial: true },
    { ...each, partial: false },
  ]),
)(
  "shows drift next to a change of the rooms to $rooms, partial: $partial",
  async ({ rooms, expected, partial }) => {
    const { previous } = change;
    const planned = await session()({
      ...change,
      previous: { ...previous, params: { ...previous.params, Floors: 1 } },
      params: { Name: "host", Rooms: rooms, Floors: 1 },
      mayKeep: true,
      partial,
      drift: true,
    } as unknown as ProviderRequest);
    expect(planned).toMatchObject(expected);
    expect(planned).toHaveProperty("diff.updated", expected.diff.updated);
  },
);

/** A session with a resource whose create makes two changes. */
function twoChanges(parallelFailure?: Promise<void>) {
  const sent: string[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const Pair = resource({
    type: "test/host/Pair",
    provider: "test",
    deletes: false,
  })
    .defineSchema({})
    .defineOperations({
      create: async () => {
        async function send(change: string) {
          await beforeChange();
          signals.push(changeSignal());
          sent.push(change);
        }
        await Promise.all([send("first"), parallelFailure]);
        await send("second");
      },
      delete: async () => {},
    });
  const ask = providerSession(
    [new Pair("pair") as never],
    { app: "shop", stage: "prod" },
    "apply",
  );
  type Reply = { confirm: string };
  const create = () =>
    ask({
      op: "create",
      instance: {
        id: "pair",
        type: "test/host/Pair",
        config: {},
        params: {},
        outputs: {},
      },
    }) as Promise<Reply>;
  const resume = (id: string, lost?: string) =>
    ask({ op: "resume", id, lost }) as Promise<Reply>;
  return { sent, signals, create, resume };
}

it("asks whether the deploy still has the lock before each change", async () => {
  const { sent, create, resume } = twoChanges();
  const first = await create();
  const other = await create();
  expect(sent).toEqual([]);
  const second = await resume(first.confirm);
  expect(sent).toEqual(["first"]);
  expect(await resume(second.confirm)).toEqual({ output: {} });
  expect(sent).toEqual(["first", "second"]);

  expect(await resume(other.confirm, "Lost the lock")).toEqual({
    fault: "unknown",
    message: "Lost the lock",
  });
  expect(sent).toHaveLength(2);
});

it("returns a parallel failure while a change waits for confirmation", async () => {
  const pending = Promise.withResolvers<void>();
  const { create, resume, sent } = twoChanges(pending.promise);
  const first = await create();
  pending.reject(new Error("read failed"));
  await new Promise((resolve) => setImmediate(resolve));

  expect(await resume(first.confirm)).toEqual({
    fault: "refused",
    message: "read failed",
  });
  expect(sent).toEqual([]);
});

it("cancels outstanding requests when a provider loses the lock", async () => {
  const { signals, create, resume } = twoChanges();
  const first = await create();
  const second = await resume(first.confirm);
  expect(signals[0]?.aborted).toBe(false);
  await resume(second.confirm, "Lost the lock");
  expect(signals[0]?.aborted).toBe(true);
});

it("asks again when the answer about the lock took too long", async () => {
  vi.useFakeTimers();
  try {
    const { sent, create, resume } = twoChanges();
    const first = await create();
    await vi.advanceTimersByTimeAsync(20_000);
    const again = await resume(first.confirm);
    expect(again.confirm).not.toBe(first.confirm);
    expect(sent).toEqual([]);

    await resume(again.confirm);
    expect(sent).toEqual(["first"]);
  } finally {
    vi.useRealTimers();
  }
});

it("takes state with hashes from the TypeScript engine, and answers with values", async () => {
  const text = { propertyType: "param", value: v.string() } as const;
  const Vault = resource<{
    Key: { Name: string };
    CreateParams: { Name: string; Code: string; Labels?: object };
    UpdateParams: { Code: string; Labels?: object };
    ReadResult: { Name: string; Code: string };
  }>({ deletes: false, type: "test/host/Vault", provider: "test" })
    .defineSchema({
      Name: {
        ...text,
        presence: "required",
        primaryKey: true,
        immutable: true,
      },
      Code: { ...text, presence: "required", sensitive: true },
      Labels: {
        propertyType: "param",
        presence: "optional",
        value: v.any(),
        sensitive: [{ path: ["a"] }, { path: ["b"] }],
      },
    })
    .defineOperations({
      create: async () => {},
      update: async () => {},
      delete: async () => {},
      read: async () => ({ Name: "vault", Code: "private-code" }),
    });
  const params = { Name: "vault", Code: "private-code" };
  const vault = new Vault("vault", { config: params });
  const ask = providerSession(
    [vault as never],
    { app: "shop", stage: "prod" },
    "plan",
  );
  const stored = hideSensitive(vault, params);
  expect(JSON.stringify(stored)).not.toContain("private-");
  clearSensitiveValues();
  const decide = (Code: string) =>
    ask({
      ...change,
      previous: {
        ...change.previous,
        id: vault.id,
        type: vault.type,
        config: stored,
        params: stored,
        output: stored,
      },
      params: { ...params, Code },
      partial: false,
      drift: true,
    } as unknown as ProviderRequest);

  await expect(decide("private-code")).resolves.toMatchObject({
    decision: "noop",
  });
  await expect(decide("private-new")).resolves.toMatchObject({
    decision: "update",
  });
  await expect(
    ask({
      op: "read",
      instance: {
        id: vault.id,
        type: vault.type,
        config: params,
        params,
        outputs: params,
      },
    } as unknown as ProviderRequest),
  ).resolves.toMatchObject({ output: params });
});
