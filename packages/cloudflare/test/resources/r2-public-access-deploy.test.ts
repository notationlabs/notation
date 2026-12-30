import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { R2Bucket, R2PublicAccess } from "src/resources/r2";
import { calls, fail, mockFetch, ok } from "../mock-api";

// This test runs a whole deploy, because deploy reads the access after the
// resource's `create`.

const scope = { app: "shop", stage: "dev" };
const BucketName = "shop--dev--uploads";

let runtime: NodeDurableRuntime;
let bucketExists: boolean;
let enabled: boolean;
// How many reads after a PUT still return the access as it was before.
let staleReads: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  bucketExists = false;
  enabled = false;
  staleReads = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) =>
    new URL(url).pathname.endsWith("/domains/managed")
      ? answerDomain(method, body)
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
  if (!bucketExists) {
    return fail(404, 10006, "The specified bucket does not exist.");
  }
  return ok({ name: BucketName, storage_class: "Standard" });
}

function answerDomain(method: string, body: unknown) {
  const domain = { domain: "pub-1.r2.dev", bucketId: "1" };
  if (method === "PUT") {
    enabled = JSON.parse(body as string).enabled;
    return ok({ ...domain, enabled });
  }
  if (enabled && staleReads > 0) {
    staleReads--;
    return ok({ ...domain, enabled: false });
  }
  return ok({ ...domain, enabled });
}

it("reads the access again when the read after the create still shows it off", async () => {
  staleReads = 1;
  const { resources } = await collectResourceGraph(
    () => {
      const bucket = new R2Bucket("bucket:uploads", {
        config: {
          BucketName,
          Jurisdiction: "default",
          StorageClass: "Standard",
        },
      });
      new R2PublicAccess("bucket:uploads:public", {
        config: {},
        dependencies: { bucket },
      });
    },
    { scope },
  );

  await runHoldingDeployment({
    runtime,
    resources,
    registry: createResourceRegistry([R2Bucket, R2PublicAccess]),
    emit: () => {},
    executionId: "deploy-1",
    workflowId: "deploy",
  });

  expect(
    calls
      .filter(({ url }) => url.endsWith("/domains/managed"))
      .map(({ method }) => method),
  ).toEqual(["GET", "PUT", "GET", "GET"]);
});
