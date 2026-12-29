import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlan, type Overrides } from "@notation/reconciler";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { ArtifactsNamespace } from "src/resources/artifacts";
import { calls, fail, mockFetch, ok } from "../mock-api";

const NAMESPACES_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/artifacts/namespaces";
const NAMESPACE_URL = `${NAMESPACES_URL}/shop--dev--Agents`;

const key = { AccountId: "acc", Namespace: "shop--dev--Agents" };
const params = { ...key, Jurisdiction: "eu" as const };
const { AccountId: _, ...config } = params;

const namespace = new ArtifactsNamespace("namespace:agents", { config });

const missing = () => fail(404, 10200, "Namespace not found");

const found = () =>
  ok({
    namespace: params.Namespace,
    jurisdiction: params.Jurisdiction,
    repo_count: 0,
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
  });

/**
 * Mocks the calls of a create. The check for an existing namespace gets the
 * response `missing`, and the create call gets the response `created`.
 */
const mockCreate = (created: () => Response) =>
  mockFetch((call) => (call.method === "GET" ? missing() : created()));

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("ArtifactsNamespace", () => {
  it("checks that the name is free, then creates the namespace", async () => {
    mockCreate(found);

    await namespace.create(params);

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["GET", NAMESPACE_URL],
      ["POST", NAMESPACES_URL],
    ]);
    expect(JSON.parse(calls[1]!.body as string)).toEqual({
      namespace: "shop--dev--Agents",
      jurisdiction: "eu",
    });
  });

  it("doesn't take over a namespace that exists already", async () => {
    mockFetch(found);

    await expect(namespace.create(params)).rejects.toThrow(
      "An Artifacts namespace named shop--dev--Agents already exists in the Cloudflare account acc.",
    );
    expect(calls).toHaveLength(1);
  });

  it("doesn't take over a namespace that only the create call finds, such as one in another case", async () => {
    mockCreate(() => fail(409, 10201, "Namespace already exists"));

    const error = await namespace.create(params).catch((e) => e);
    expect(error.constructor).toBe(Error);
    expect(error.message).toContain(
      "Its name may differ in upper and lower case.",
    );
  });

  it("reports a create whose response was a server error as unknown", async () => {
    mockCreate(() => fail(500, 10400, "Internal error"));

    await expect(namespace.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("doesn't report the create as unknown when the check for an existing namespace fails", async () => {
    mockFetch(() => fail(500, 10400, "Internal error"));

    const error = await namespace.create(params).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(error).toMatchObject({ status: 500, message: "Internal error" });
    expect(calls).toHaveLength(1);
  });

  it.each([
    [10305, "Namespace deletion is already in progress"],
    [10306, "Namespace activation is already in progress"],
  ])(
    "tries a create and a delete again after the error %d",
    async (code, message) => {
      mockCreate(() => fail(409, code, message));

      for (const call of [
        namespace.create(params),
        namespace.delete(key, {} as any),
      ]) {
        await expect(call).rejects.toBeInstanceOf(
          ResourceOperationPendingError,
        );
      }
    },
  );

  it("reads only the key, so that another jurisdiction never plans a replace", async () => {
    mockFetch(found);

    await expect(namespace.read!(key)).resolves.toEqual(key);
  });

  it("reads a missing namespace as not found, and deletes it without an error", async () => {
    mockFetch(missing);

    await expect(namespace.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
    await expect(namespace.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("doesn't take a permission error for a missing namespace", async () => {
    mockFetch(() => fail(401, 10000, "Authentication error"));

    for (const call of [namespace.read!(key), namespace.delete(key, {} as any)])
      await expect(call).rejects.toMatchObject({
        status: 401,
        message: "Authentication error",
      });
  });

  it("deletes the namespace", async () => {
    mockFetch(() => new Response(null, { status: 204 }));

    await namespace.delete(key, {} as any);

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["DELETE", NAMESPACE_URL],
    ]);
  });

  it("says what to do when the namespace to delete has repositories", async () => {
    mockFetch(() => fail(409, 10202, "Namespace is not empty"));

    await expect(namespace.delete(key, {} as any)).rejects.toThrow(
      "still has repositories, and Cloudflare deletes only an empty namespace. Delete its repositories, then try again.",
    );
  });

  it("takes the account from CLOUDFLARE_ACCOUNT_ID", async () => {
    await expect(namespace.getParams()).resolves.toEqual(params);
  });
});

describe("the config of an ArtifactsNamespace", () => {
  const declare = (changes: object) =>
    new ArtifactsNamespace("namespace:declared", {
      config: { ...config, ...changes },
    });

  it.each(["ab", "1b", "A.b_c-d", "ab.", "ab_", "a".repeat(63)])(
    "accepts the name %s",
    (Namespace) => {
      expect(() => declare({ Namespace })).not.toThrow();
    },
  );

  it.each([
    "a",
    "-ab",
    ".ab",
    "_ab",
    "ab-",
    "a b",
    "a/b",
    "aé",
    "a".repeat(64),
  ])("rejects the name %s", (Namespace) => {
    expect(() => declare({ Namespace })).toThrow(
      "An Artifacts namespace name must be 2 to 63 letters",
    );
  });

  it.each(["a..b", "ab.."])(
    "rejects the name %s, which Cloudflare couldn't delete",
    (Namespace) => {
      expect(() => declare({ Namespace })).toThrow(
        "can't have two dots in a row",
      );
    },
  );

  it.each(["EU", "default", null])(
    "rejects the jurisdiction %s",
    (Jurisdiction) => {
      expect(() => declare({ Jurisdiction })).toThrow(/Invalid Jurisdiction/);
    },
  );
});

describe("a change to an ArtifactsNamespace", () => {
  const id = "cloudflare:artifacts-namespace:namespace:agents";
  const allowed: Overrides = {
    replace: [{ id }],
    overrideLossProtection: [id],
  };

  const plan = async (
    changes: object,
    overrides?: Overrides,
    recorded: object = params,
  ) => {
    const { nodes } = await createPlan({
      app: "app",
      stage: "test",
      resources: [
        new ArtifactsNamespace("namespace:agents", {
          config: { ...config, ...changes },
        }),
      ],
      state: stateWith(recorded),
      driftDetection: false,
      deploymentId: "app:test",
      overrides,
    });
    return nodes[0];
  };

  it.each([{ Namespace: "shop--dev--agents" }, { Jurisdiction: "us" }])(
    "is refused without the override: %j",
    async (changes) => {
      await expect(plan(changes)).rejects.toThrow(
        "cloudflare:artifacts-namespace:namespace:agents: Cloudflare can't change an Artifacts namespace, so a replace deletes it",
      );
    },
  );

  it("is refused with only --replace, also when no param changes", async () => {
    await expect(plan({}, { replace: [{ id }] })).rejects.toThrow(
      "To replace it, pass --override-loss-protection cloudflare:artifacts-namespace:namespace:agents with --replace.",
    );
  });

  it("replaces the namespace with --override-loss-protection, and deletes the old one first", async () => {
    await expect(plan({ Jurisdiction: "us" }, allowed)).resolves.toMatchObject({
      decision: "replace",
      replaceOrder: "delete-first",
      replaceFields: [
        { name: "Jurisdiction", known: true },
        { requested: true, known: true },
      ],
    });
  });

  it("is refused for the account, even with --override-loss-protection", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "other");

    await expect(plan({}, allowed)).rejects.toThrow(
      "CLOUDFLARE_ACCOUNT_ID is other, but this Artifacts namespace was created in the account acc.",
    );
  });

  it("isn't needed when an unset jurisdiction is set to unrestricted", async () => {
    await expect(
      plan({ Jurisdiction: "unrestricted" }, undefined, key),
    ).resolves.toMatchObject({ decision: "noop" });
  });

  /** Returns a state in which the namespace has the params `recorded`. */
  function stateWith(recorded: object) {
    const record = {
      version: 1,
      id,
      type: "cloudflare/artifacts/ArtifactsNamespace",
      provider: "@notation/cloudflare/resources",
      config: {},
      params: recorded,
      output: recorded,
      dependsOn: [],
      lastOperation: "create" as const,
      lastOperationAt: "2026-12-01T00:00:00.000Z",
    } as any;
    return {
      get: async (id: string) => (id === record.id ? record : undefined),
      values: async () => [record],
    };
  }
});
