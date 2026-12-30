import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { R2Bucket, R2LifecycleRule } from "src/resources/r2";
import { calls, fail, mockFetch, ok } from "../mock-api";

// This test runs a whole deploy, because deploy reads the rule after the
// resource's `create`.

const scope = { app: "shop", stage: "dev" };
const BucketName = "shop--dev--uploads";

const noSuchBucket = () =>
  fail(404, 10006, "The specified bucket does not exist.");

let runtime: NodeDurableRuntime;
let bucketExists: boolean;
let rules: unknown[];
// How many reads of the rules after a PUT answer that the bucket is missing.
let missingReads: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  bucketExists = false;
  rules = [];
  missingReads = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) =>
    new URL(url).pathname.endsWith("/lifecycle")
      ? answerLifecycle(method, body)
      : answerBucket(method),
  );
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function answerBucket(method: string) {
  if (method === "POST") bucketExists = true;
  if (!bucketExists) return noSuchBucket();
  return ok({ name: BucketName, storage_class: "Standard" });
}

function answerLifecycle(method: string, body: unknown) {
  if (method === "PUT") {
    ({ rules } = JSON.parse(body as string));
    return ok({});
  }
  if (rules.length > 0 && missingReads > 0) {
    missingReads--;
    return noSuchBucket();
  }
  return ok({ rules });
}

it("reads the rule again when the read after the create misses the new bucket", async () => {
  missingReads = 1;
  const { resources } = await collectResourceGraph(
    () => {
      const bucket = new R2Bucket("bucket:uploads", {
        config: {
          BucketName,
          Jurisdiction: "default",
          StorageClass: "Standard",
        },
      });
      new R2LifecycleRule("rule:expire", {
        config: {
          RuleId: "expire",
          Enabled: true,
          DeleteObjectsTransition: {
            Condition: { Type: "Age", MaxAge: 86400 },
          },
        },
        dependencies: { bucket },
      });
    },
    { scope },
  );

  await runHoldingDeployment({
    runtime,
    resources,
    registry: createResourceRegistry([R2Bucket, R2LifecycleRule]),
    emit: () => {},
    executionId: "deploy-1",
    workflowId: "deploy",
  });

  expect(
    calls
      .filter(({ url }) => url.endsWith("/lifecycle"))
      .map(({ method }) => method),
  ).toEqual(["GET", "PUT", "GET", "GET"]);
});
