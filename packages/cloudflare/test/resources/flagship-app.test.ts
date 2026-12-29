import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlan } from "@notation/reconciler";
import {
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { FlagshipApp } from "src/resources/flagship";
import { calls, fail, mockFetch, ok } from "../mock-api";

const APPS_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/flagship/apps";
const APP_URL = `${APPS_URL}/a1`;

const key = { AccountId: "acc", AppId: "a1" };
const params = { AccountId: "acc", AppName: "checkout" };

const app = new FlagshipApp("app:checkout", {
  config: { AppName: "checkout" },
});

const stored = {
  id: "a1",
  name: "checkout",
  created_at: "2026-12-27T03:15:10.902Z",
  updated_at: "2026-12-27T03:15:10.902Z",
  updated_by: "unknown",
};

/** An error of Flagship, which has no code. */
const flagshipError = (status: number, message: string) =>
  Response.json(
    { success: false, errors: [{ message }], result: null },
    { status },
  );
const missing = () => flagshipError(404, "App not found");

const bodyOf = (index: number) => JSON.parse(calls[index]!.body as string);

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("create", () => {
  it("sends the name and returns the ID", async () => {
    mockFetch(() => ok(stored));

    expect(await app.getParams()).toEqual(params);
    expect(await app.create(params)).toEqual({ AppId: "a1" });
    expect(calls).toMatchObject([{ method: "POST", url: APPS_URL }]);
    expect(bodyOf(0)).toEqual({ name: "checkout" });
  });

  it("doesn't know the outcome when no answer arrives", async () => {
    mockFetch(() => {
      throw new TypeError("lost response");
    });

    await expect(app.create(params)).rejects.toSatisfy(
      ResourceCreationUnknownError.is,
    );
  });

  it("knows that a refused create made nothing", async () => {
    mockFetch(() => fail(401, 10000, "Authentication error"));

    const error = await app.create(params).catch((error) => error);
    expect(error.message).toContain("Authentication error");
    expect(ResourceCreationUnknownError.is(error)).toBe(false);
  });

  it("has no find, so deploy never takes over an app with the same name", () => {
    expect(app.find).toBeUndefined();
  });
});

describe("read", () => {
  it("returns the name, and leaves out what a write to a flag changes", async () => {
    mockFetch(() => ok(stored));

    expect(await app.read(key)).toEqual({ ...key, AppName: "checkout" });
    expect(calls).toMatchObject([{ method: "GET", url: APP_URL }]);
  });

  it("reports an app that doesn't exist", async () => {
    mockFetch(missing);

    await expect(app.read(key)).rejects.toSatisfy(ResourceNotFoundError.is);
  });

  it("doesn't report an app as missing when the token can't read it", async () => {
    mockFetch(() => flagshipError(403, "Forbidden"));

    const error = await app.read(key).catch((error) => error);
    expect(error.message).toContain("Forbidden");
    expect(ResourceNotFoundError.is(error)).toBe(false);
  });
});

it("renames the app in place", async () => {
  mockFetch(() => ok({ ...stored, name: "payments" }));
  const renamed = { ...params, AppName: "payments" };

  await app.update!(key, renamed, renamed, {} as never);

  expect(calls).toMatchObject([{ method: "PUT", url: APP_URL }]);
  expect(bodyOf(0)).toEqual({ name: "payments" });
});

describe("delete", () => {
  it("deletes the app", async () => {
    mockFetch(() => ok({ id: "a1" }));

    await app.delete!(key, {} as never);
    expect(calls).toMatchObject([{ method: "DELETE", url: APP_URL }]);
  });

  it("accepts that the app is already gone", async () => {
    mockFetch(missing);

    await expect(app.delete!(key, {} as never)).resolves.toBeUndefined();
  });

  it("names the Worker that binds the app, and says what to do", async () => {
    const refusal =
      "Cannot delete app 'a1': it is referenced by Worker script(s): shop";
    mockFetch(() => flagshipError(409, refusal));

    const error = await app.delete!(key, {} as never).catch((error) => error);
    expect(ResourceDeletionRefusedError.is(error)).toBe(true);
    expect(error.message).toContain(`${refusal}. Cloudflare checks`);
    expect(error.message).toContain(
      "Upload a version without the binding to the app, or delete the Worker",
    );
  });

  it("tries again after a rate limit", async () => {
    mockFetch(() => fail(400, 971, "Please wait, rate limited"));

    await expect(app.delete!(key, {} as never)).rejects.toSatisfy(
      ResourceOperationPendingError.is,
    );
  });
});

describe("the name", () => {
  const isValid = async (name: string) => {
    const schema = app.schema.AppName.value as any;
    return !(await schema["~standard"].validate(name)).issues;
  };

  it.each(["a", "_", "-a-", "Shop_dev--1", "a".repeat(64)])(
    "can be %j",
    async (name) => expect(await isValid(name)).toBe(true),
  );

  it.each([
    "",
    " ",
    "a".repeat(65),
    "my app",
    "my.app",
    "café",
    " shop",
    "shop\n",
  ])("can't be %j", async (name) => expect(await isValid(name)).toBe(false));
});

describe("a replace", () => {
  const plan = (overrideLossProtection?: string[]) => {
    const record = {
      version: 1,
      id: app.id,
      type: app.type,
      provider: "@notation/cloudflare/resources",
      config: {},
      params,
      output: { ...params, ...key },
      dependsOn: [],
      lastOperation: "create",
      lastOperationAt: "2026-12-27T00:00:00.000Z",
    } as any;
    return createPlan({
      app: "app",
      stage: "test",
      resources: [app],
      state: {
        get: async (id: string) => (id === app.id ? record : undefined),
        values: async () => [record],
      },
      driftDetection: false,
      deploymentId: "app:test",
      overrides: { replace: [{ id: app.id }], overrideLossProtection },
    });
  };

  it("fails with --replace alone, and names the flag that allows it", async () => {
    await expect(plan()).rejects.toThrow(
      "cloudflare:flagship-app:app:checkout: Replacing this Flagship app would delete it and its feature flags. To replace it, pass --override-loss-protection cloudflare:flagship-app:app:checkout with --replace.",
    );
  });

  it("is planned with --override-loss-protection", async () => {
    expect((await plan([app.id])).nodes[0]).toMatchObject({
      id: app.id,
      decision: "replace",
    });
  });
});
