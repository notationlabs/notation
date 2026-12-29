import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import {
  ArtifactsNamespace,
  ArtifactsRepository,
} from "src/resources/artifacts";
import { fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over a
// repository outside the resource's `create`.

const scope = { app: "shop", stage: "dev" };
const Namespace = "shop--dev--agents";
const RepositoryName = "memory";

type Repository = { name: string; description: string | null };

let directory: string;
let runtime: NodeDurableRuntime;
let namespaceExists: boolean;
/** The repositories of the fake namespace, by lowercase name. */
let repositories: Map<string, Repository>;
let loseCreateReply: boolean;
let creates: number;
let executions: number;

beforeEach(async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-artifacts-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: path.join(directory, "workflows.db"),
  });
  namespaceExists = false;
  repositories = new Map();
  loseCreateReply = false;
  creates = 0;
  executions = 0;

  mockFetch(({ method, url, body }) => {
    const [, repository] = new URL(url).pathname.split("/repos");
    return repository === undefined
      ? answerNamespace(method)
      : answerRepository(method, repository.slice(1), body);
  });
});

function answerNamespace(method: string) {
  const namespace = { namespace: Namespace, jurisdiction: "unrestricted" };
  if (method === "POST") {
    namespaceExists = true;
    return ok(namespace);
  }
  if (!namespaceExists) return fail(404, 10200, "Namespace not found");
  if (method === "GET") return ok(namespace);
  if (repositories.size > 0) return fail(409, 10202, "Namespace is not empty");
  namespaceExists = false;
  return new Response(null, { status: 204 });
}

// As at Cloudflare, names are unique ignoring case, and a read or a delete
// finds a name in any case.
function answerRepository(method: string, name: string, body: unknown) {
  if (method === "POST") {
    const { name, description = null } = JSON.parse(body as string);
    if (repositories.has(name.toLowerCase())) {
      return fail(409, 10201, `repo already exists: ${name}`);
    }
    creates++;
    repositories.set(name.toLowerCase(), { name, description });
    if (loseCreateReply) throw new TypeError("lost response");
    return ok(repositories.get(name.toLowerCase()));
  }
  const repository = repositories.get(name.toLowerCase());
  if (!repository) return fail(404, 10200, "Repository not found");
  if (method === "DELETE") repositories.delete(name.toLowerCase());
  return ok({
    ...repository,
    remote: `https://acc.artifacts.cloudflare.net/git/${Namespace}/${repository.name}.git`,
  });
}

afterEach(async () => {
  await runtime.close();
  await rm(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(workflowId: "deploy" | "destroy") {
  const { resources } = await collectResourceGraph(
    () => {
      const namespace = new ArtifactsNamespace("namespace:agents", {
        config: { Namespace },
      });
      new ArtifactsRepository("repository:memory", {
        config: { RepositoryName, Description: "Ours" },
        dependencies: { namespace },
      });
    },
    { scope },
  );
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([ArtifactsNamespace, ArtifactsRepository]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({
        ...options,
        workflowId,
        params: { approval: "all" },
      }));
}

it.each([RepositoryName, "Memory"])(
  "doesn't take over the existing repository %s",
  async (name) => {
    const existing = { name, description: "Theirs" };
    repositories.set(RepositoryName, existing);

    await expect(run("deploy")).rejects.toThrow(
      `already has a repository named ${name}`,
    );

    expect([...repositories.values()]).toEqual([existing]);
  },
);

it("records a repository whose create lost its response, and destroys it before its namespace", async () => {
  loseCreateReply = true;

  await run("deploy");
  await run("deploy");
  expect([...repositories.keys()]).toEqual([RepositoryName]);
  expect(creates).toBe(1);

  await run("destroy");
  expect(repositories.size).toBe(0);
  expect(namespaceExists).toBe(false);
});

it("keeps a repository that was created again outside notation with other settings", async () => {
  await run("deploy");
  const other = { name: RepositoryName, description: "Theirs" };
  repositories.set(RepositoryName, other);

  await run("deploy");

  expect([...repositories.values()]).toEqual([other]);
  expect(creates).toBe(1);
});

it("creates a repository again that was deleted outside notation", async () => {
  await run("deploy");
  repositories.clear();

  await run("deploy");

  expect([...repositories.keys()]).toEqual([RepositoryName]);
  expect(creates).toBe(2);
});
