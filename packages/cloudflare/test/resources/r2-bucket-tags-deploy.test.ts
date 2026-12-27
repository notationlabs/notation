import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { R2Bucket, R2BucketTags } from "src/resources/r2";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over
// tags outside the resource's `create`.

const scope = { app: "shop", stage: "dev" };
const BucketName = "shop--dev--uploads";
const ours = { team: "platform", env: "dev" };
const theirs = { theirs: "1" };

let directory: string;
let runtime: NodeDurableRuntime;
let bucketExists: boolean;
let tags: Record<string, string>;
let losePutReply: boolean;
let executions: number;

beforeEach(async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-bucket-tags-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: path.join(directory, "workflows.db"),
  });
  bucketExists = false;
  tags = {};
  losePutReply = false;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) =>
    new URL(url).pathname.endsWith("/tags")
      ? answerTags(method, body)
      : answerBucket(method),
  );
});

function answerBucket(method: string) {
  const bucket = { name: BucketName, storage_class: "Standard" };
  if (method === "POST") {
    bucketExists = true;
    return ok(bucket);
  }
  if (!bucketExists) {
    return fail(404, 10006, "The specified bucket does not exist.");
  }
  if (method === "DELETE") {
    // The tags stay, as Cloudflare keeps the tags of a deleted bucket.
    bucketExists = false;
  }
  return ok(bucket);
}

function answerTags(method: string, body: unknown) {
  if (method === "DELETE") {
    tags = {};
    return new Response(null, { status: 204 });
  }
  if (method === "PUT") {
    if (!bucketExists) return fail(404, 1008, "Resource not found");
    tags = JSON.parse(body as string).tags;
    if (losePutReply) {
      losePutReply = false;
      throw new TypeError("lost response");
    }
  }
  return ok({ type: "r2_bucket", id: BucketName, tags, etag: "v1:etag" });
}

afterEach(async () => {
  await runtime.close();
  await rm(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(
  workflowId: "deploy" | "destroy",
  {
    withTags = true,
    Tags = ours as Record<string, string>,
    id = "bucket:uploads:tags",
    Jurisdiction = "default" as "default" | "eu",
  } = {},
) {
  const { resources } = await collectResourceGraph(
    () => {
      const bucket = new R2Bucket("bucket:uploads", {
        config: { BucketName, Jurisdiction, StorageClass: "Standard" },
      });
      if (!withTags) return;
      new R2BucketTags(id, {
        config: { Tags },
        dependencies: { bucket },
      });
    },
    { scope },
  );
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([R2Bucket, R2BucketTags]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({ ...options, workflowId }));
}

const puts = () =>
  calls
    .filter(({ method, url }) => method === "PUT" && url.endsWith("/tags"))
    .map(({ body }) => JSON.parse(body as string).tags);

it("doesn't take over tags that were set outside notation", async () => {
  await run("deploy", { withTags: false });
  tags = theirs;

  await expect(run("deploy")).rejects.toThrow("already has tags");

  expect(tags).toEqual(theirs);
});

it("doesn't take over the tags of a deleted bucket that had the name", async () => {
  tags = theirs;

  await expect(run("deploy")).rejects.toThrow(
    "Cloudflare keeps the tags of a deleted bucket",
  );

  expect(tags).toEqual(theirs);
});

it("sends no second PUT when the tags match the config, and one when the config changes", async () => {
  await run("deploy");
  await run("deploy");
  await run("deploy", { Tags: { env: "dev", team: "platform" } });
  expect(puts()).toEqual([ours]);

  await run("deploy", { Tags: { env: "prod" } });
  expect(puts()).toEqual([ours, { env: "prod" }]);
});

it("deploys a tag with the key constructor", async () => {
  const Tags = { constructor: "acme" } as unknown as Record<string, string>;
  await run("deploy", { Tags });
  await run("deploy", { Tags });

  expect(puts()).toEqual([Tags]);
});

it.each([
  ["changed", { ...ours, team: "theirs" }],
  ["added", { ...ours, extra: "1" }],
  ["deleted", {}],
])("sets back tags that were %s outside notation", async (_, drifted) => {
  await run("deploy");
  tags = drifted;

  await run("deploy");

  expect(tags).toEqual(ours);
});

it("keeps the tags when the bucket was deleted outside notation", async () => {
  await run("deploy");
  bucketExists = false;

  await run("deploy");

  expect(bucketExists).toBe(true);
  expect(tags).toEqual(ours);
});

it("records a create that lost its response, and deletes the tags when the resource is removed", async () => {
  losePutReply = true;

  await run("deploy");
  await run("deploy");
  expect(puts()).toEqual([ours]);

  await run("deploy", { withTags: false });
  expect(tags).toEqual({});
  expect(bucketExists).toBe(true);
});

it("fails when the id changes, and tags the bucket for the new id after a deploy without the resource", async () => {
  const id = "bucket:uploads:renamed";
  await run("deploy");

  await expect(run("deploy", { id })).rejects.toThrow(
    "If you changed the id of the bucket's R2BucketTags, deploy without the resource, then add it with the new id and deploy again.",
  );
  expect(tags).toEqual(ours);

  await run("deploy", { withTags: false });
  await run("deploy", { id });
  await run("deploy", { id });
  expect(tags).toEqual(ours);
});

it("refuses a bucket outside the default jurisdiction before it creates the bucket", async () => {
  await expect(run("deploy", { Jurisdiction: "eu" })).rejects.toThrow(
    "bucket:uploads is in the eu jurisdiction, and Cloudflare allows tags only for a bucket in the default jurisdiction.",
  );

  expect(bucketExists).toBe(false);
});

it("deletes the tags before the bucket on destroy", async () => {
  await run("deploy");
  calls.length = 0;
  await run("destroy");

  expect(
    calls
      .filter(({ method }) => method === "DELETE")
      .map(({ url }) => new URL(url).pathname.split("/").at(-1)),
  ).toEqual(["tags", BucketName]);
  expect(tags).toEqual({});
  expect(bucketExists).toBe(false);
});
