import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { R2Bucket, R2LocalUploads } from "src/resources/r2";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over
// a setting outside the resource's `create`.

const scope = { app: "shop", stage: "dev" };
const BucketName = "shop--dev--uploads";

let directory: string;
let runtime: NodeDurableRuntime;
let bucketExists: boolean;
let enabled: boolean;
let losePutReply: boolean;
let executions: number;

beforeEach(async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-local-uploads-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: path.join(directory, "workflows.db"),
  });
  bucketExists = false;
  enabled = false;
  losePutReply = false;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) =>
    new URL(url).pathname.endsWith("/local-uploads")
      ? answerLocalUploads(method, body)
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
    bucketExists = false;
    enabled = false;
  }
  return ok(bucket);
}

function answerLocalUploads(method: string, body: unknown) {
  if (!bucketExists) {
    return fail(404, 10006, "The specified bucket does not exist.");
  }
  if (method !== "PUT") return ok({ enabled });
  enabled = JSON.parse(body as string).enabled;
  if (losePutReply) {
    losePutReply = false;
    throw new TypeError("lost response");
  }
  return ok({});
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
    withLocalUploads = true,
    id = "bucket:uploads:local",
    Jurisdiction = "default" as "default" | "eu",
  } = {},
) {
  const { resources } = await collectResourceGraph(
    () => {
      const bucket = new R2Bucket("bucket:uploads", {
        config: { BucketName, Jurisdiction, StorageClass: "Standard" },
      });
      if (!withLocalUploads) return;
      new R2LocalUploads(id, {
        config: {},
        dependencies: { bucket },
      });
    },
    { scope },
  );
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([R2Bucket, R2LocalUploads]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({ ...options, workflowId }));
}

const puts = () =>
  calls
    .filter(
      ({ method, url }) => method === "PUT" && url.endsWith("/local-uploads"),
    )
    .map(({ body }) => JSON.parse(body as string).enabled);

it("doesn't take over local uploads that were turned on outside notation", async () => {
  await run("deploy", { withLocalUploads: false });
  enabled = true;

  await expect(run("deploy")).rejects.toThrow("already has local uploads on");

  expect(puts()).toEqual([]);
});

it("sends no second PUT when nothing changed", async () => {
  await run("deploy");
  await run("deploy");

  expect(puts()).toEqual([true]);
});

it("turns local uploads on again after they were turned off outside notation", async () => {
  await run("deploy");
  enabled = false;

  await run("deploy");

  expect(enabled).toBe(true);
});

it("records a create that lost its response, and turns local uploads off when the resource is removed", async () => {
  losePutReply = true;

  await run("deploy");
  await run("deploy");
  expect(puts()).toEqual([true]);

  await run("deploy", { withLocalUploads: false });
  expect(enabled).toBe(false);
  expect(bucketExists).toBe(true);
});

it("fails when the id changes, and turns local uploads on for the new id after a deploy without the resource", async () => {
  const id = "bucket:uploads:renamed";
  await run("deploy");

  await expect(run("deploy", { id })).rejects.toThrow(
    "If you changed the id of the bucket's R2LocalUploads, deploy without the resource, then add it with the new id and deploy again.",
  );
  expect(enabled).toBe(true);

  await run("deploy", { withLocalUploads: false });
  expect(enabled).toBe(false);

  await run("deploy", { id });
  await run("deploy", { id });
  expect(enabled).toBe(true);
  expect(puts()).toEqual([true, false, true]);
});

it("refuses a bucket outside the default jurisdiction before it creates the bucket", async () => {
  await expect(run("deploy", { Jurisdiction: "eu" })).rejects.toThrow(
    "bucket:uploads is in the eu jurisdiction, and Cloudflare allows local uploads only for a bucket in the default jurisdiction.",
  );

  expect(bucketExists).toBe(false);
});

it("turns local uploads off before it deletes the bucket on destroy", async () => {
  await run("deploy");
  calls.length = 0;
  await run("destroy");

  expect(
    calls.map(({ method }) => method).filter((method) => method !== "GET"),
  ).toEqual(["PUT", "DELETE"]);
  expect(bucketExists).toBe(false);
});
