import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { R2Bucket, R2CorsPolicy } from "src/resources/r2";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over a
// policy outside the resource's `create`.

const scope = { app: "shop", stage: "dev" };
const BucketName = "shop--dev--uploads";

const rulesFor = (origin: string) => [
  { allowed: { methods: ["GET"], origins: [origin] } },
];

let directory: string;
let runtime: NodeDurableRuntime;
let bucketExists: boolean;
let rules: unknown;
let losePutReply: boolean;
let executions: number;

beforeEach(async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-cors-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: path.join(directory, "workflows.db"),
  });
  bucketExists = false;
  rules = undefined;
  losePutReply = false;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) =>
    new URL(url).pathname.endsWith("/cors")
      ? answerCors(method, body)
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
    rules = undefined;
  }
  return ok(bucket);
}

function answerCors(method: string, body: unknown) {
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
    rules = undefined;
    return ok({});
  }
  return rules === undefined
    ? fail(404, 10059, "The CORS configuration does not exist.")
    : ok({ rules });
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
    origin = "https://ours.example",
    withPolicy = true,
    policyId = "bucket:uploads:cors",
  } = {},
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
      if (!withPolicy) return;
      new R2CorsPolicy(policyId, {
        config: {
          Rules: [{ Allowed: { Methods: ["GET"], Origins: [origin] } }],
        },
        dependencies: { bucket },
      });
    },
    { scope },
  );
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([R2Bucket, R2CorsPolicy]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({ ...options, workflowId }));
}

const corsPuts = () =>
  calls.filter(({ method, url }) => method === "PUT" && url.endsWith("/cors"))
    .length;

it("doesn't take over a policy that was set outside notation", async () => {
  await run("deploy", { withPolicy: false });
  rules = rulesFor("https://theirs.example");

  await expect(run("deploy")).rejects.toThrow("already has a CORS policy");

  expect(rules).toEqual(rulesFor("https://theirs.example"));
});

it("sends no second PUT when the policy matches the config, and one when the config changes", async () => {
  await run("deploy");
  await run("deploy");
  expect(corsPuts()).toBe(1);

  await run("deploy", { origin: "https://new.example" });
  expect(rules).toEqual(rulesFor("https://new.example"));
  expect(corsPuts()).toBe(2);
});

it("sets back rules that were changed outside notation", async () => {
  await run("deploy");
  rules = rulesFor("https://theirs.example");

  await run("deploy");

  expect(rules).toEqual(rulesFor("https://ours.example"));
});

it("records a policy whose create lost its response, and deletes it when it is removed from the config", async () => {
  losePutReply = true;

  await run("deploy");
  await run("deploy");
  expect(rules).toEqual(rulesFor("https://ours.example"));

  await run("deploy", { withPolicy: false });
  expect(rules).toBeUndefined();
  expect(bucketExists).toBe(true);
});

it("moves a policy to a new id in two deploys, as one deploy creates before it deletes", async () => {
  await run("deploy");

  await expect(run("deploy", { policyId: "cors:new" })).rejects.toThrow(
    "already has a CORS policy",
  );
  expect(rules).toEqual(rulesFor("https://ours.example"));

  await run("deploy", { withPolicy: false });
  await run("deploy", { policyId: "cors:new" });
  expect(rules).toEqual(rulesFor("https://ours.example"));
});

it("deletes the policy and the bucket on destroy", async () => {
  await run("deploy");
  await run("destroy");

  expect(rules).toBeUndefined();
  expect(bucketExists).toBe(false);
});
