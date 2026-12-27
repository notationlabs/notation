import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { R2Bucket, R2BucketLockConfiguration } from "src/resources/r2";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over
// rules outside the resource's `create`.

const scope = { app: "shop", stage: "dev" };
const BucketName = "shop--dev--uploads";

const rulesFor = (date: string) => [
  { id: "a", enabled: true, condition: { type: "Date", date } },
  {
    id: "b",
    enabled: true,
    prefix: "logs/",
    condition: { type: "Age", maxAgeSeconds: 3600 },
  },
];

const ours = rulesFor("2031-06-15T00:00:00.000Z");
const theirs = rulesFor("2040-01-01T00:00:00.000Z");

let directory: string;
let runtime: NodeDurableRuntime;
let bucketExists: boolean;
let rules: unknown[];
let losePutReply: boolean;
let executions: number;

beforeEach(async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-lock-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: path.join(directory, "workflows.db"),
  });
  bucketExists = false;
  rules = [];
  losePutReply = false;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) =>
    new URL(url).pathname.endsWith("/lock")
      ? answerLock(method, body)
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
    rules = [];
  }
  return ok(bucket);
}

function answerLock(method: string, body: unknown) {
  if (!bucketExists) {
    return fail(404, 10006, "The specified bucket does not exist.");
  }
  if (method === "PUT") {
    rules = JSON.parse(body as string).rules;
    if (losePutReply) {
      losePutReply = false;
      throw new TypeError("lost response");
    }
    return ok({});
  }
  if (method === "DELETE") {
    rules = [];
    return ok({});
  }
  return ok({ rules });
}

afterEach(async () => {
  await runtime.close();
  await rm(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(
  workflowId: "deploy" | "destroy",
  { date = "2031-06-15", withLock = true, lockId = "bucket:uploads:lock" } = {},
) {
  const { resources } = await collectResourceGraph(
    () => {
      const bucket = new R2Bucket("bucket:uploads", {
        config: {
          BucketName,
          Jurisdiction: "default",
          StorageClass: "Standard",
        },
      });
      if (!withLock) return;
      new R2BucketLockConfiguration(lockId, {
        config: {
          // Not in the order of the read, with a date that it returns in
          // another form.
          Rules: [
            {
              Id: "b",
              Enabled: true,
              Prefix: "logs/",
              Condition: { Type: "Age", MaxAgeSeconds: 3600 },
            },
            {
              Id: "a",
              Enabled: true,
              Condition: { Type: "Date", Date: date },
            },
          ],
        },
        dependencies: { bucket },
      });
    },
    { scope },
  );
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([R2Bucket, R2BucketLockConfiguration]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({ ...options, workflowId }));
}

const lockPuts = () =>
  calls.filter(({ method, url }) => method === "PUT" && url.endsWith("/lock"))
    .length;

it("doesn't take over rules that were set outside notation", async () => {
  await run("deploy", { withLock: false });
  rules = theirs;

  await expect(run("deploy")).rejects.toThrow("already has lock rules");

  expect(rules).toEqual(theirs);
});

it("sends no second PUT when the rules match the config, and one when the config changes", async () => {
  await run("deploy");
  await run("deploy");
  expect(lockPuts()).toBe(1);

  await run("deploy", { date: "2032-06-15T02:00:00+02:00" });
  expect(rules).toEqual(rulesFor("2032-06-15T00:00:00.000Z"));
  expect(lockPuts()).toBe(2);
});

it("sets back rules that were changed outside notation", async () => {
  await run("deploy");
  rules = theirs;

  await run("deploy");

  expect(rules).toEqual(ours);
});

it("records rules whose create lost its response, and deletes them when they are removed from the config", async () => {
  losePutReply = true;

  await run("deploy");
  await run("deploy");
  expect(rules).toEqual(ours);

  await run("deploy", { withLock: false });
  expect(rules).toEqual([]);
  expect(bucketExists).toBe(true);
});

it("moves the rules to a new resource id in two deploys, as one deploy creates before it deletes", async () => {
  await run("deploy");

  await expect(run("deploy", { lockId: "lock:new" })).rejects.toThrow(
    "already has lock rules",
  );
  expect(rules).toEqual(ours);

  await run("deploy", { withLock: false });
  await run("deploy", { lockId: "lock:new" });
  expect(rules).toEqual(ours);
});

it("deletes the rules and the bucket on destroy", async () => {
  await run("deploy");
  await run("destroy");

  expect(rules).toEqual([]);
  expect(bucketExists).toBe(false);
});
