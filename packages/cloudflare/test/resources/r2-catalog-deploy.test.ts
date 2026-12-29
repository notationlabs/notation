import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { R2Bucket, R2Catalog } from "src/resources/r2";
import { sourceValues, TestSource } from "../fixtures/test-source";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over
// a catalog, and when to send a token, outside the resource's operations.

const scope = { app: "shop", stage: "dev" };
const BucketName = "shop--dev--lake";

type Catalog = { active: boolean; token?: string; hasNamespace?: boolean };

let directory: string;
let runtime: NodeDurableRuntime;
let bucketExists: boolean;
let catalog: Catalog | undefined;
let loseEnableReply: boolean;
let executions: number;

const setToken = (value: string) =>
  sourceValues.set("CATALOG_TOKEN", { value, revision: randomUUID() });

beforeEach(async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-catalog-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: path.join(directory, "workflows.db"),
  });
  bucketExists = false;
  catalog = undefined;
  loseEnableReply = false;
  executions = 0;
  calls.length = 0;
  setToken("first-token");

  mockFetch(({ method, url, body }) =>
    url.includes("/basin-catalog/")
      ? answerCatalog(url.split(BucketName)[1]!, body)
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
  // The catalog stays, as it does in Cloudflare.
  if (method === "DELETE") bucketExists = false;
  return ok(bucket);
}

function answerCatalog(action: string, body: unknown) {
  const names = {
    id: "c1",
    name: `acc_${BucketName}`,
    catalog_uri: `https://catalog.cloudflarestorage.com/acc/${BucketName}`,
  };
  if (action === "/enable") {
    if (!bucketExists) {
      return fail(404, 40406, `R2 bucket not found: acc/${BucketName}`);
    }
    const token = JSON.parse(body as string).credential?.token;
    catalog = { ...catalog, active: true, ...(token && { token }) };
    if (loseEnableReply) {
      loseEnableReply = false;
      throw new TypeError("lost response");
    }
    return ok(names);
  }
  if (!catalog) return fail(404, 40401, "Warehouse not found");
  if (action === "/delete") {
    if (catalog.hasNamespace) {
      return fail(409, 10409, "WarehouseNotEmpty: Warehouse is not empty");
    }
    catalog = undefined;
    return new Response(null, { status: 204 });
  }
  return ok({
    ...names,
    bucket: BucketName,
    status: catalog.active ? "active" : "inactive",
    jurisdiction: "default",
    credential_status: catalog.token ? "present" : "absent",
  });
}

afterEach(async () => {
  await runtime.close();
  await rm(directory, { recursive: true, force: true });
  sourceValues.clear();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(
  workflowId: "deploy" | "destroy",
  {
    withCatalog = true,
    withToken = false,
    id = "bucket:lake:catalog",
    Jurisdiction = "default" as "default" | "eu" | "fedramp",
    nullToken = false,
  } = {},
) {
  const { resources } = await collectResourceGraph(
    () => {
      const bucket = new R2Bucket("bucket:lake", {
        config: { BucketName, Jurisdiction, StorageClass: "Standard" },
      });
      if (!withCatalog) return;
      const source =
        withToken &&
        new TestSource("catalog-token", { config: { key: "CATALOG_TOKEN" } });
      new R2Catalog(id, {
        config: source
          ? { Token: source.credentials.value }
          : nullToken
            ? { Token: null }
            : {},
        dependencies: { bucket },
      });
    },
    { scope },
  );
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([R2Bucket, R2Catalog]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({ ...options, workflowId }));
}

/** The token of each enable, or `undefined` for one without a token. */
const enables = () =>
  calls
    .filter(({ url }) => url.endsWith("/enable"))
    .map(({ body }) => JSON.parse(body as string).credential?.token);

it("doesn't take over a catalog that was enabled outside notation", async () => {
  await run("deploy", { withCatalog: false });
  catalog = { active: true };

  await expect(run("deploy")).rejects.toThrow("already has a catalog");

  expect(enables()).toEqual([]);
  await run("destroy", { withCatalog: false });
  expect(catalog).toEqual({ active: true });
});

it("enables the catalog, and sends nothing when nothing changed", async () => {
  await run("deploy");
  await run("deploy");

  expect(enables()).toEqual([undefined]);
});

it("enables a catalog again that was disabled or deleted outside notation", async () => {
  await run("deploy");
  catalog!.active = false;
  await run("deploy");
  expect(catalog).toEqual({ active: true });

  catalog = undefined;
  await run("deploy");
  expect(catalog).toEqual({ active: true });
});

it("sends the token only when it is new or changed, or Cloudflare lost it", async () => {
  await run("deploy");
  await run("deploy", { withToken: true });
  await run("deploy", { withToken: true });
  expect(enables()).toEqual([undefined, "first-token"]);

  catalog!.active = false;
  await run("deploy", { withToken: true });
  expect(enables().slice(2)).toEqual([undefined]);

  setToken("second-token");
  await run("deploy", { withToken: true });
  expect(enables().slice(3)).toEqual(["second-token"]);

  // The catalog was deleted and enabled again outside notation.
  catalog = { active: true };
  await run("deploy", { withToken: true });
  expect(enables().slice(4)).toEqual(["second-token"]);
  expect(JSON.stringify(await runtime.state.values())).not.toContain(
    "second-token",
  );
});

it("refuses to remove the token", async () => {
  await run("deploy", { withToken: true });

  await expect(run("deploy")).rejects.toThrow(
    "Cloudflare can't remove the API token",
  );
});

it("records a create that lost its response, and deletes the catalog when the resource is removed", async () => {
  loseEnableReply = true;

  await run("deploy", { withToken: true });
  await run("deploy", { withToken: true });
  expect(enables()).toEqual(["first-token"]);

  await run("deploy", { withCatalog: false });
  expect(catalog).toBeUndefined();
  expect(bucketExists).toBe(true);
});

it("keeps the catalog when the id changes", async () => {
  await run("deploy");

  await expect(run("deploy", { id: "bucket:lake:renamed" })).rejects.toThrow(
    "If you changed the id of the bucket's R2Catalog, change it back.",
  );
  expect(catalog).toEqual({ active: true });

  await run("deploy");
  expect(enables()).toEqual([undefined]);
});

it("refuses a bucket outside the default and fedramp jurisdictions before it creates the bucket", async () => {
  await expect(run("deploy", { Jurisdiction: "eu" })).rejects.toThrow(
    "cloudflare:r2-bucket:bucket:lake is in the eu jurisdiction, and Cloudflare allows a catalog only for a bucket in the default or fedramp jurisdiction.",
  );

  expect(bucketExists).toBe(false);
});

it("refuses a fedramp bucket without a token before it creates the bucket", async () => {
  for (const nullToken of [false, true]) {
    await expect(
      run("deploy", { Jurisdiction: "fedramp", nullToken }),
    ).rejects.toThrow(
      "cloudflare:r2-bucket:bucket:lake is in the fedramp jurisdiction, and Cloudflare enables a catalog there only with an API token. Set Token in the config of cloudflare:r2-catalog:bucket:lake:catalog.",
    );
  }

  expect(bucketExists).toBe(false);
  expect(enables()).toEqual([]);
});

it("enables the catalog of a fedramp bucket with its token, and sends a rotated one", async () => {
  await run("deploy", { Jurisdiction: "fedramp", withToken: true });
  await run("deploy", { Jurisdiction: "fedramp", withToken: true });
  expect(enables()).toEqual(["first-token"]);

  setToken("second-token");
  await run("deploy", { Jurisdiction: "fedramp", withToken: true });
  expect(enables()).toEqual(["first-token", "second-token"]);
});

it("deletes the catalog before the bucket on destroy, and keeps both when the catalog has namespaces", async () => {
  await run("deploy");
  catalog!.hasNamespace = true;
  await expect(run("destroy")).rejects.toThrow("still has namespaces");
  expect(bucketExists).toBe(true);

  catalog!.hasNamespace = false;
  await run("destroy");
  expect(catalog).toBeUndefined();
  expect(bucketExists).toBe(false);
});
