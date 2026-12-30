import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { R2Bucket, R2PublicAccess } from "src/resources/r2";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy reads the access after the
// resource's `create`, and again at the start of the next deploy.

const scope = { app: "shop", stage: "dev" };
const BucketName = "shop--dev--uploads";

let runtime: NodeDurableRuntime;
let bucketExists: boolean;
let enabled: boolean;
let turnedOnAt: number;
// Whether the read `sinceTurnedOn` milliseconds after the PUT returns the
// access as it was before.
let isStale: (sinceTurnedOn: number) => boolean;
let executions: number;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  bucketExists = false;
  enabled = false;
  isStale = () => false;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) =>
    new URL(url).pathname.endsWith("/domains/managed")
      ? answerDomain(method, body)
      : answerBucket(method),
  );
});

afterEach(() => {
  runtime.close();
  vi.useRealTimers();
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
    turnedOnAt = Date.now();
    return ok({ ...domain, enabled });
  }
  const stale = enabled && isStale(Date.now() - turnedOnAt);
  return ok({ ...domain, enabled: enabled && !stale });
}

async function deploy() {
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

  // The clock runs fast only while an operation waits. Otherwise the time
  // in which reads are stale would end during the first deploy.
  let waiting = false;
  let done = false;
  const deployed = runHoldingDeployment({
    runtime,
    resources,
    registry: createResourceRegistry([R2Bucket, R2PublicAccess]),
    emit: ({ event }) => {
      waiting = event === "reconciler.operation.waiting";
    },
    executionId: `deploy-${++executions}`,
    workflowId: "deploy",
  }).finally(() => {
    done = true;
  });
  // A rejection is reported by the `await` below.
  deployed.catch(() => {});
  while (!done) {
    await vi.advanceTimersByTimeAsync(waiting ? 1_000 : 5);
    await new Promise((resolve) => setImmediate(resolve));
  }
  await deployed;
}

const domainCalls = () =>
  calls
    .filter(({ url }) => url.endsWith("/domains/managed"))
    .map(({ method }) => method);

it("reads the access again when the read after the create still shows it off", async () => {
  let staleReads = 1;
  isStale = () => staleReads-- > 0;

  await deploy();

  expect(domainCalls()).toEqual(["GET", "PUT", "GET", "GET"]);
});

it("creates the access only once when reads for 14.25 seconds after the PUT show it off again after a read that shows it on", async () => {
  let reads = 0;
  isStale = (sinceTurnedOn) => ++reads > 1 && sinceTurnedOn <= 14_250;

  await deploy();
  await deploy();

  expect(domainCalls()).toEqual(["GET", "PUT", "GET", "GET"]);
});
