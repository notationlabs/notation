import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import {
  collectResourceGraph,
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buckets, networking, projects, services } from "src/resources";

type Sent = { call: string; variables: any; token: string | null };
let sent: Sent[];
let answers: Record<string, unknown>;

const denied = {
  errors: [
    {
      message: "Not Authorized",
      extensions: { code: "INTERNAL_SERVER_ERROR" },
    },
  ],
};

beforeEach(() => {
  sent = [];
  answers = {};
  vi.stubEnv("RAILWAY_API_TOKEN", "account");
  vi.stubEnv("RAILWAY_TOKEN", "");
  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const { query, variables } = (await request.json()) as any;
      const call = /\{\s*(\w+)/.exec(query)![1]!;
      sent.push({
        call,
        variables,
        token:
          request.headers.get("Project-Access-Token") ??
          request.headers.get("Authorization"),
      });
      const answer = answers[call];
      return Response.json(
        answer === denied ? denied : { data: { [call]: answer } },
      );
    },
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const calls = () => sent.map(({ call }) => call);
const page = (nodes: object[], next?: string) => ({
  edges: nodes.map((node) => ({ node })),
  pageInfo: { hasNextPage: Boolean(next), endCursor: next ?? "" },
});

describe("ProjectToken", () => {
  const config = {
    ProjectId: "p",
    EnvironmentId: "e",
    ProjectTokenName: "ci",
  };
  const key = { ProjectId: "p", ProjectTokenId: "t" };
  const token = new projects.ProjectToken("token:ci", { config });

  it("asks the new token for its ID", async () => {
    answers = { projectTokenCreate: "secret", projectToken: { id: "t" } };
    await expect(token.create(config)).resolves.toEqual({
      ProjectTokenId: "t",
      Value: "secret",
    });
    expect(sent.map(({ call, token }) => [call, token])).toEqual([
      ["projectTokenCreate", "Bearer account"],
      ["projectToken", "secret"],
    ]);
  });

  it("says which token to delete if the ID stays unknown", async () => {
    answers = { projectTokenCreate: "secret", projectToken: denied };
    const error = await token.create(config).catch((error) => error);
    expect(ResourceCreationUnknownError.is(error)).toBe(true);
    expect(error.message).toContain("a token named ci");
    expect(error.message).not.toContain("secret");
  });

  it("takes a token for missing only if the list doesn't have it", async () => {
    answers = { projectTokens: page([{ id: "other" }]) };
    await expect(token.read!(key)).rejects.toThrow(ResourceNotFoundError);
    answers = { projectTokens: denied };
    await expect(token.read!(key)).rejects.not.toThrow(ResourceNotFoundError);
  });
});

describe("Variable", () => {
  const key = {
    ProjectId: "p",
    EnvironmentId: "e",
    ServiceId: "s",
    VariableName: "KEY",
  };
  const config = { ...key, Value: "v" };
  const variable = new services.Variable("variable:key", { config });

  it("refuses a variable that exists already", async () => {
    answers = { variables: { KEY: "old" } };
    await expect(variable.create(config)).rejects.toThrow(
      ResourceAlreadyExistsError,
    );
    expect(calls()).toEqual(["variables"]);
  });

  it("writes a new variable", async () => {
    answers = { variables: {}, variableUpsert: true };
    await variable.create(config);
    expect(calls()).toEqual(["variables", "variableUpsert"]);
    expect(sent[1]!.variables.input).toMatchObject({ name: "KEY", value: "v" });
  });

  it("fails the deploy and keeps the old value if the variable exists", async () => {
    answers = { variables: { KEY: "theirs" }, variableUpsert: true };
    const scope = { app: "shop", stage: "dev" };
    const runtime = new NodeDurableRuntime({
      deployment: scope,
      databasePath: ":memory:",
    });
    const { resources } = await collectResourceGraph(
      () => void new services.Variable("variable:key", { config }),
      { scope },
    );
    try {
      await expect(
        runHoldingDeployment({
          runtime,
          resources,
          registry: createResourceRegistry([services.Variable]),
          emit: () => {},
          executionId: "deploy-1",
          workflowId: "deploy",
        }),
      ).rejects.toThrow("already");
    } finally {
      runtime.close();
    }
    expect(calls()).not.toContain("variableUpsert");
  });

  it("never returns the value from a read", async () => {
    answers = { variables: { KEY: "v" } };
    await expect(variable.read!(key)).resolves.toEqual(key);
  });

  it("doesn't take a variable for missing if Railway refuses", async () => {
    answers = { variables: denied };
    const error = await variable.read!(key).catch((error) => error);
    expect(error).toBeInstanceOf(Error);
    expect(ResourceNotFoundError.is(error)).toBe(false);
  });

  it("accepts a failed delete only if the variable is gone", async () => {
    const remove = () => variable.delete!(key, {} as never, undefined as never);
    answers = { variableDelete: denied, variables: {} };
    await expect(remove()).resolves.toBeUndefined();
    answers = { variableDelete: denied, variables: { KEY: "v" } };
    await expect(remove()).rejects.toThrow();
  });
});

describe("Project", () => {
  const key = { WorkspaceId: "w", ProjectId: "p" };
  const project = new projects.Project("project:web", {
    config: { WorkspaceId: "w", ProjectName: "web" },
  });

  it("looks for the project on every page of the workspace", async () => {
    const pages = [page([{ id: "a" }], "1"), page([{ id: "p", name: "web" }])];
    Object.defineProperty(answers, "projects", { get: () => pages.shift() });
    await expect(project.read!(key)).resolves.toMatchObject({
      ProjectName: "web",
    });
    expect(calls()).toEqual(["projects", "projects"]);
  });

  it("doesn't take a 404 in front of the API for a missing project", async () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
    for (const call of [
      project.read!(key),
      project.delete!(key, {} as never, undefined as never),
    ]) {
      const error = await call.catch((error) => error);
      expect(error).toBeInstanceOf(Error);
      expect(ResourceNotFoundError.is(error)).toBe(false);
    }
  });

  it("doesn't take an answer without a list for a missing project", async () => {
    answers = { projects: { edges: null, pageInfo: { hasNextPage: false } } };
    const error = await project.read!(key).catch((error) => error);
    expect(error).toBeInstanceOf(Error);
    expect(ResourceNotFoundError.is(error)).toBe(false);
  });

  it("takes a deleted project for missing, but not a refusal", async () => {
    answers = { projects: page([{ id: "p", deletedAt: "2027-01-01" }]) };
    await expect(project.read!(key)).rejects.toThrow(ResourceNotFoundError);
    answers = { projects: denied };
    const error = await project.read!(key).catch((error) => error);
    expect(ResourceNotFoundError.is(error)).toBe(false);
  });
});

describe("ServiceDomain", () => {
  it("keeps the old port in the config after a change in Railway", async () => {
    const config = { EnvironmentId: "e", ServiceId: "s", TargetPort: 8080 };
    const domain = new networking.ServiceDomain("domain:web", { config });
    const key = {
      EnvironmentId: "e",
      ServiceId: "s",
      ProjectId: "p",
      ServiceDomainId: "d",
    };
    answers = {
      domains: {
        serviceDomains: [
          {
            id: "d",
            environmentId: "e",
            serviceId: "s",
            projectId: "p",
            domain: "web.example",
            targetPort: 9090,
          },
        ],
      },
    };
    // Deploy sees no port, so it finds no difference from the config.
    await expect(domain.read!(key)).resolves.toEqual({
      ...key,
      Domain: "web.example",
    });
  });
});

describe("Service", () => {
  it("changes the image without touching the name", async () => {
    const config = {
      ProjectId: "p",
      ServiceName: "web",
      Source: { image: "nginx:2" },
    };
    const service = new services.Service("service:web", { config });
    answers = { serviceConnect: { id: "s" } };
    await service.update!(
      { ProjectId: "p", ServiceId: "s" } as never,
      { Source: config.Source } as never,
      config as never,
      {} as never,
      undefined as never,
    );
    expect(sent.map(({ call, variables }) => [call, variables])).toEqual([
      ["serviceConnect", { id: "s", input: { image: "nginx:2" } }],
    ]);
  });
});

describe("Bucket", () => {
  const config = {
    ProjectId: "p",
    EnvironmentId: "e",
    BucketName: "files",
    Region: "ams",
  };
  const key = { ProjectId: "p", EnvironmentId: "e", BucketId: "b" };
  const bucket = new buckets.Bucket("bucket:files", { config });
  const nothingStaged = { patch: {}, status: "STAGED" };
  const isMissing = () =>
    bucket.read!(key).then(
      () => false,
      (error) => ResourceNotFoundError.is(error),
    );

  it("puts a new bucket in its environment", async () => {
    answers = {
      environmentStagedChanges: nothingStaged,
      bucketCreate: { id: "b" },
      environmentPatchCommit: "commit",
    };
    await expect(bucket.create(config)).resolves.toEqual({ BucketId: "b" });
    expect(sent.at(-1)!.variables).toMatchObject({
      environmentId: "e",
      patch: { buckets: { b: { region: "ams", isCreated: true } } },
    });
  });

  it("names the bucket that isn't in an environment", async () => {
    answers = {
      environmentStagedChanges: nothingStaged,
      bucketCreate: { id: "b" },
      environmentPatchCommit: denied,
    };
    const error = await bucket.create(config).catch((thrown) => thrown);
    expect(ResourceCreationUnknownError.is(error)).toBe(true);
    expect(error.message).toContain("with the ID b");
  });

  it("changes nothing while somebody else's changes wait", async () => {
    answers = {
      environment: { config: { buckets: { b: {} } } },
      environmentStagedChanges: {
        patch: { services: { s: {} } },
        status: "STAGED",
      },
    };
    await expect(bucket.create(config)).rejects.toThrow("aren't deployed");
    await expect(
      bucket.delete!(key, {} as never, undefined as never),
    ).rejects.toThrow("aren't deployed");
    expect(calls()).not.toContain("bucketCreate");
    expect(calls()).not.toContain("environmentPatchCommit");
  });

  it("takes a bucket for missing only if the configuration shows it", async () => {
    answers = { environment: { config: { buckets: { b: {} } } } };
    await expect(isMissing()).resolves.toBe(false);
    answers = {
      environment: { config: { buckets: { b: { isDeleted: true } } } },
    };
    await expect(isMissing()).resolves.toBe(true);
    answers = { environment: { config: {} } };
    await expect(isMissing()).resolves.toBe(true);
    answers = { environment: { config: null } };
    await expect(isMissing()).resolves.toBe(false);
    answers = { environment: denied };
    await expect(isMissing()).resolves.toBe(false);
  });
});
