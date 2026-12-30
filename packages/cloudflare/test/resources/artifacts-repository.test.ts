import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlan, type Overrides } from "@notation/reconciler";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import {
  ArtifactsNamespace,
  ArtifactsRepository,
} from "src/resources/artifacts";
import { calls, fail, mockFetch, ok } from "../mock-api";

const REPOSITORIES_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/artifacts/namespaces/agents/repos";
const REPOSITORY_URL = `${REPOSITORIES_URL}/Memory`;
const Remote = "https://acc.artifacts.cloudflare.net/git/agents/Memory.git";

const key = {
  AccountId: "acc",
  Namespace: "agents",
  RepositoryName: "Memory",
};
const config = {
  RepositoryName: "Memory",
  Description: "What the agent learned",
  DefaultBranch: "release/1.x",
  ReadOnly: true,
};
const params = { ...key, ...config };

const declare = (changes: object = {}, namespaceChanges: object = {}) => {
  const namespace = new ArtifactsNamespace("namespace:agents", {
    config: { Namespace: "agents", ...namespaceChanges },
  });
  const repository = new ArtifactsRepository("repository:memory", {
    config: { ...config, ...changes },
    dependencies: { namespace },
  });
  return { namespace, repository };
};

const { repository } = declare();

const missing = () => fail(404, 10200, "Repository not found");

const found = (name = params.RepositoryName) =>
  ok({
    id: "0123456789abcdef",
    name,
    description: params.Description,
    default_branch: params.DefaultBranch,
    remote: Remote,
    read_only: params.ReadOnly,
    source: null,
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    last_push_at: null,
  });

/**
 * Mocks the calls of a create. The check for an existing repository gets the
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

describe("ArtifactsRepository", () => {
  it("checks that the name is free, then creates the repository", async () => {
    mockCreate(found);

    await repository.create(params);

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["GET", REPOSITORY_URL],
      ["POST", REPOSITORIES_URL],
    ]);
    expect(JSON.parse(calls[1]!.body as string)).toEqual({
      name: "Memory",
      description: "What the agent learned",
      default_branch: "release/1.x",
      read_only: true,
    });
  });

  it.each(["Memory", "memory"])(
    "doesn't take over the existing repository %s",
    async (existing) => {
      mockFetch(() => found(existing));

      await expect(repository.create(params)).rejects.toThrow(
        `The Artifacts namespace agents already has a repository named ${existing}, and names are unique ignoring case.`,
      );
      expect(calls).toHaveLength(1);
    },
  );

  it("tries a create again while the name of a deleted repository is taken", async () => {
    mockCreate(() => fail(409, 10201, "repo already exists: Memory"));

    const error = await repository.create(params).catch((e) => e);
    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect(error.message).toContain("hasn't released the name Memory");
    // A context would tell deploy that the create call applied.
    expect(error.callbackContext).toBeUndefined();
  });

  it("reports a create whose response was a server error as unknown", async () => {
    mockCreate(() => fail(500, 10400, "Internal error"));

    await expect(repository.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("doesn't report the create as unknown when the check for an existing repository fails", async () => {
    mockFetch(() => fail(500, 10400, "Internal error"));

    const error = await repository.create(params).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(error).toMatchObject({ status: 500, message: "Internal error" });
    expect(calls).toHaveLength(1);
  });

  it("tries each operation again while the repository is being imported", async () => {
    mockFetch(() =>
      fail(
        409,
        10302,
        'Repository "Memory" is currently being imported and is not yet available.',
      ),
    );

    for (const call of [
      repository.create(params),
      repository.read!(key),
      repository.delete(key, {} as any),
    ]) {
      await expect(call).rejects.toBeInstanceOf(ResourceOperationPendingError);
    }
  });

  it("reads only the key and the remote, so that other settings never plan a replace", async () => {
    mockFetch(() => found());

    await expect(repository.read!(key)).resolves.toEqual({ ...key, Remote });
  });

  it("reads a missing repository as not found, and deletes it without an error", async () => {
    mockFetch(missing);

    await expect(repository.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
    await expect(repository.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("doesn't take a permission error for a missing repository", async () => {
    mockFetch(() => fail(401, 10000, "Authentication error"));

    for (const call of [
      repository.read!(key),
      repository.delete(key, {} as any),
    ]) {
      await expect(call).rejects.toMatchObject({
        status: 401,
        message: "Authentication error",
      });
    }
  });

  it("deletes the repository", async () => {
    mockFetch(() =>
      Response.json(
        { success: true, errors: [], result: { id: "0123456789abcdef" } },
        { status: 202 },
      ),
    );

    await repository.delete(key, {} as any);

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["DELETE", REPOSITORY_URL],
    ]);
  });
});

describe("the config of an ArtifactsRepository", () => {
  it.each(["a", "1", "A.b_c-d", "a.", "a_", "a-", "a.git", "a".repeat(256)])(
    "accepts the name %s",
    (RepositoryName) => {
      expect(() => declare({ RepositoryName })).not.toThrow();
    },
  );

  it.each(["", "-a", ".a", "_a", "a b", "a/b", "aé", "a".repeat(257)])(
    "rejects the name %j",
    (RepositoryName) => {
      expect(() => declare({ RepositoryName })).toThrow(
        "An Artifacts repository name must be 1 to 256 letters",
      );
    },
  );

  it.each(["a..b", "a.."])(
    "rejects the name %s, which Cloudflare couldn't delete",
    (RepositoryName) => {
      expect(() => declare({ RepositoryName })).toThrow(
        "can't have two dots in a row",
      );
    },
  );

  it("counts the characters of a description as Cloudflare does", () => {
    for (const character of ["a", "😀"]) {
      expect(() =>
        declare({ Description: character.repeat(1024) }),
      ).not.toThrow();
      expect(() => declare({ Description: character.repeat(1025) })).toThrow(
        "at most 1,024 characters",
      );
    }
    expect(() => declare({ Description: "" })).not.toThrow();
  });

  it("rejects a description that Cloudflare would store with other characters", () => {
    expect(() => declare({ Description: "a😀\nb" })).not.toThrow();
    for (const Description of ["a\ud83d", "\ude00a"]) {
      expect(() => declare({ Description })).toThrow(
        "can't have an unpaired surrogate",
      );
    }
  });

  it.each([
    "main",
    "release/1.x",
    "a-",
    "a.lockfile",
    "a/HEAD",
    "a".repeat(256),
  ])("accepts the default branch %s", (DefaultBranch) => {
    expect(() => declare({ DefaultBranch })).not.toThrow();
  });

  it.each(["", "-a", "/a", ".a", "a b", "a~1", "a".repeat(257)])(
    "rejects the default branch %j",
    (DefaultBranch) => {
      expect(() => declare({ DefaultBranch })).toThrow(
        "A default branch must be 1 to 256 letters",
      );
    },
  );

  it.each(["a..b", "a.", "a/", "a//b", "a/.b", "a.lock", "a.lock/b", "HEAD"])(
    "rejects the default branch %s, which Cloudflare or Git refuses",
    (DefaultBranch) => {
      expect(() => declare({ DefaultBranch })).toThrow(
        "must be a branch name that Git accepts",
      );
    },
  );
});

describe("a change to an ArtifactsRepository", () => {
  const id = "cloudflare:artifacts-repository:repository:memory";
  const allowed: Overrides = {
    replace: [{ id }],
    overrideLossProtection: [id],
  };

  const plan = async (
    changes: object,
    overrides?: Overrides,
    {
      namespaceChanges = {},
      recorded = params,
    }: { namespaceChanges?: object; recorded?: object } = {},
  ) => {
    const { namespace, repository } = declare(changes, namespaceChanges);
    const { nodes } = await createPlan({
      app: "app",
      stage: "test",
      resources: [namespace, repository],
      state: stateWith([
        record(
          "cloudflare:artifacts-namespace:namespace:agents",
          "ArtifactsNamespace",
          { AccountId: "acc", Namespace: "agents" },
          [],
        ),
        record(id, "ArtifactsRepository", recorded, [
          "cloudflare:artifacts-namespace:namespace:agents",
        ]),
      ]),
      driftDetection: false,
      deploymentId: "app:test",
      overrides,
    });
    return nodes.find((node) => node.id === id);
  };

  it.each([
    { RepositoryName: "memory" },
    { Description: "Other" },
    { DefaultBranch: "main" },
    { ReadOnly: false },
  ])("is refused without the override: %j", async (changes) => {
    await expect(plan(changes)).rejects.toThrow(
      `${id}: Cloudflare can't change an Artifacts repository`,
    );
  });

  it("is refused with only --replace, also when no param changes", async () => {
    await expect(plan({}, { replace: [{ id }] })).rejects.toThrow(
      `To replace it, pass --override-loss-protection ${id} with --replace.`,
    );
  });

  it("replaces the repository with --override-loss-protection, and deletes the old one first", async () => {
    await expect(plan({ ReadOnly: false }, allowed)).resolves.toMatchObject({
      decision: "replace",
      replaceOrder: "delete-first",
      replaceFields: [
        { name: "ReadOnly", known: true },
        { requested: true, known: true },
      ],
    });
  });

  it.each([{ Jurisdiction: "eu" }, { Namespace: "agents-2" }])(
    "needs its own override when the namespace is replaced: %j",
    async (namespaceChanges) => {
      const namespaceId = "cloudflare:artifacts-namespace:namespace:agents";
      await expect(
        plan(
          {},
          {
            replace: [{ id: namespaceId }],
            overrideLossProtection: [namespaceId],
          },
          { namespaceChanges },
        ),
      ).rejects.toThrow(
        `${id}: Cloudflare can't change an Artifacts repository`,
      );

      await expect(
        plan(
          {},
          {
            replace: [{ id: namespaceId }, { id }],
            overrideLossProtection: [namespaceId, id],
          },
          { namespaceChanges },
        ),
      ).resolves.toMatchObject({
        decision: "replace",
        replacedDependency: namespaceId,
      });
    },
  );

  it("isn't needed when an unset field is set to its default", async () => {
    await expect(
      plan(
        { Description: undefined, DefaultBranch: "main", ReadOnly: false },
        undefined,
        { recorded: key },
      ),
    ).resolves.toMatchObject({ decision: "noop" });
  });
});

function record(id: string, type: string, params: object, dependsOn: string[]) {
  return {
    version: 1,
    id,
    type: `cloudflare/artifacts/${type}`,
    provider: "@notation/cloudflare/resources",
    config: {},
    params,
    output: { ...params, Remote },
    dependsOn,
    lastOperation: "create" as const,
    lastOperationAt: "2026-12-01T00:00:00.000Z",
  } as any;
}

function stateWith(records: any[]) {
  return {
    get: async (id: string) => records.find((record) => record.id === id),
    values: async () => records,
  };
}
