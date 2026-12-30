import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeDurableRuntime, createNotationRouter } from "@notation/core";
import { keepDeploymentHold } from "@notation/reconciler/durable";
import {
  createPlan,
  createResourceRegistry,
  type ReconcilerEvent,
} from "@notation/reconciler";
import {
  collectResourceGraph,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { errorMetadata } from "@notation/blueprints-core";
import { R2Bucket } from "src/resources/r2/r2-bucket";
import { forgetCreate } from "../fixtures/unrecorded-create";

type Call = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
};
let calls: Call[];

function mockFetch(respond: (call: Call) => Response | Promise<Response>) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const call = {
      method: init?.method ?? "GET",
      url: String(url),
      headers: Object.fromEntries(new Headers(init?.headers)),
      body: init?.body === undefined ? undefined : JSON.parse(init.body as any),
    };
    calls.push(call);
    return respond(call);
  });
}

function mockResponses(responses: Response[]) {
  mockFetch(() => responses.shift()!);
}

const ok = (result: unknown = null) =>
  Response.json({ success: true, errors: [], result });

const fail = (status: number, code: number | undefined, message = "failed") =>
  Response.json(
    { success: false, errors: [{ code, message }], result: null },
    { status },
  );

const noSuchBucket = () =>
  fail(404, 10006, "The specified bucket does not exist.");

const BUCKETS_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/r2/buckets";

const params = {
  AccountId: "acc",
  BucketName: "app--dev--uploads",
  Jurisdiction: "default" as const,
  StorageClass: "Standard" as const,
};

const { StorageClass: _, ...key } = params;

const bucket = new R2Bucket("bucket:uploads", {
  config: {
    BucketName: params.BucketName,
    Jurisdiction: params.Jurisdiction,
    StorageClass: params.StorageClass,
  },
});

beforeEach(() => {
  calls = [];
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("R2Bucket", () => {
  it("checks that the name is free, then creates the bucket", async () => {
    mockFetch((call) => (call.method === "GET" ? noSuchBucket() : ok({})));

    await bucket.create({ ...params, LocationHint: "weur" });

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["GET", `${BUCKETS_URL}/app--dev--uploads`],
      ["POST", BUCKETS_URL],
    ]);
    expect(calls[1]!.body).toEqual({
      name: "app--dev--uploads",
      locationHint: "weur",
      storageClass: "Standard",
    });
    expect(calls[1]!.headers["cf-r2-jurisdiction"]).toBe("default");
  });

  it.each([
    ["wnam", "wnam"],
    ["WNAM", "wnam"],
    ["auto", "auto"],
  ] as const)(
    "sends the location hint %s as %s",
    async (LocationHint, sent) => {
      mockFetch((call) => (call.method === "GET" ? noSuchBucket() : ok({})));

      await bucket.create({ ...params, LocationHint });

      expect(calls[1]!.body).toMatchObject({ locationHint: sent });
    },
  );

  it("leaves the location hint out of the create when it isn't set", async () => {
    mockFetch((call) => (call.method === "GET" ? noSuchBucket() : ok({})));

    await bucket.create(params);

    expect(calls[1]!.body).not.toHaveProperty("locationHint");
  });

  it.each(["AUTO", "Wnam", "", "us"])(
    "rejects the location hint %j when it is declared",
    (LocationHint) => {
      expect(
        () =>
          new R2Bucket("bucket:hint", {
            config: { ...bucket.config, LocationHint: LocationHint as any },
          }),
      ).toThrow("Invalid LocationHint");
    },
  );

  it("doesn't keep the location hint in state, so a change to it doesn't replace the bucket", () => {
    const output = { ...params, LocationHint: "weur" as const };

    expect(bucket.toState(output)).not.toHaveProperty("LocationHint");
    expect(bucket.toComparable(output)).not.toHaveProperty("LocationHint");
  });

  it("sends the jurisdiction header on every request", async () => {
    const euParams = { ...params, Jurisdiction: "eu" as const };
    const { StorageClass: _, ...euKey } = euParams;
    mockResponses([
      noSuchBucket(),
      ok({}),
      ok({ storage_class: "Standard" }),
      ok({}),
      ok({}),
    ]);

    await bucket.create(euParams);
    await bucket.read!(euKey);
    await bucket.update!(euKey, {} as any, euParams, euParams);
    await bucket.delete(euKey, {} as any);

    expect(calls).toHaveLength(5);
    for (const call of calls) {
      expect(call.headers["cf-r2-jurisdiction"]).toBe("eu");
    }
  });

  it("doesn't take over a bucket that exists already", async () => {
    mockFetch(() => ok({ name: "app--dev--uploads" }));

    await expect(bucket.create(params)).rejects.toThrow(
      "A bucket named app--dev--uploads already exists in the default jurisdiction of the Cloudflare account acc. Give the bucket another name",
    );
    expect(calls).toHaveLength(1);
  });

  it("fails with Cloudflare's message for an invalid name", async () => {
    mockFetch((call) =>
      call.method === "GET"
        ? noSuchBucket()
        : fail(400, 10005, "The specified bucket name is not valid."),
    );

    const error = await bucket.create(params).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(error.message).toBe("The specified bucket name is not valid.");
    expect(errorMetadata(error)).toEqual({
      provider: "Cloudflare",
      call: "POST /accounts/{account_id}/r2/buckets",
      method: "POST",
      path: "/accounts/acc/r2/buckets",
      status: 400,
      code: "10005",
    });
  });

  it("tries a create again while Cloudflare blocks the name after a delete", async () => {
    mockFetch((call) =>
      call.method === "GET"
        ? noSuchBucket()
        : fail(
            409,
            10073,
            "Bucket was deleted at 2026-12-01T00:00:00Z; same-name recreation is blocked until 2026-12-01T00:01:00Z",
          ),
    );

    await expect(bucket.create(params)).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
  });

  it("fails a create that Cloudflare refuses because the bucket exists", async () => {
    mockFetch((call) =>
      call.method === "GET"
        ? noSuchBucket()
        : fail(
            409,
            10004,
            "The bucket you tried to create already exists, and you own it.",
          ),
    );

    await expect(bucket.create(params)).rejects.toThrow(
      "A bucket named app--dev--uploads already exists in the default jurisdiction of the Cloudflare account acc.",
    );
  });

  it("reports a create whose response was a server error as unknown", async () => {
    mockFetch((call) =>
      call.method === "GET" ? noSuchBucket() : fail(500, 10001, "internal"),
    );

    await expect(bucket.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("fails, and doesn't report the create as unknown, when the check for an existing bucket fails", async () => {
    mockFetch(() => fail(502, undefined, "bad gateway"));

    const error = await bucket.create(params).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(error).toMatchObject({ status: 502, message: "bad gateway" });
    expect(calls).toHaveLength(1);
  });

  it("reads the storage class", async () => {
    mockFetch(() =>
      ok({
        name: "app--dev--uploads",
        jurisdiction: "default",
        location: "WEUR",
        storage_class: "InfrequentAccess",
      }),
    );

    await expect(bucket.read!(key)).resolves.toEqual({
      ...key,
      StorageClass: "InfrequentAccess",
    });
  });

  it("accepts a 63-character bucket name", () => {
    const BucketName = "a".repeat(63);
    expect(
      () =>
        new R2Bucket("bucket:long", {
          config: { ...bucket.config, BucketName },
        }),
    ).not.toThrow();
  });

  it.each([
    "ab",
    "-uploads",
    "uploads-",
    "Uploads",
    "up_loads",
    "a".repeat(64),
  ])("rejects the bucket name %s when it is declared", (BucketName) => {
    expect(
      () =>
        new R2Bucket("bucket:invalid", {
          config: { ...bucket.config, BucketName },
        }),
    ).toThrow("An R2 bucket name must be 3 to 63 lowercase letters");
  });

  it.each([
    ["AccountId", /An R2 bucket can't move to another account/],
    ["BucketName", /An R2 bucket can't be renamed/],
    ["Jurisdiction", /An R2 bucket can't move to another jurisdiction/],
  ] as const)("rejects a replacement when %s changes", (name, message) => {
    const item = bucket.schema[name];
    if (item.propertyType !== "param") throw new Error("not a param");

    expect((item.rejectReplace as any)?.("old", "new")).toMatch(message);
  });

  it("reads a missing bucket as not found, and deletes it without an error", async () => {
    mockFetch(() => noSuchBucket());

    await expect(bucket.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
    await expect(bucket.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("doesn't read a 404 with another code as not found", async () => {
    mockFetch(() => fail(404, 7003, "No route for that URI"));

    const error = await bucket.read!(key).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceNotFoundError);
    expect(error).toMatchObject({ code: "7003", status: 404 });
    await expect(bucket.delete(key, {} as any)).rejects.toMatchObject({
      code: "7003",
    });
  });

  it("sets the storage class in a header", async () => {
    mockFetch(() => ok({}));

    await bucket.update!(
      key,
      { StorageClass: "InfrequentAccess" } as any,
      { ...params, StorageClass: "InfrequentAccess" },
      params,
    );

    expect(calls[0]).toMatchObject({
      method: "PATCH",
      url: `${BUCKETS_URL}/app--dev--uploads`,
      body: undefined,
    });
    expect(calls[0]!.headers["cf-r2-storage-class"]).toBe("InfrequentAccess");
  });

  it("fails an update of a bucket that is gone", async () => {
    mockFetch(() => noSuchBucket());

    await expect(
      bucket.update!(key, {} as any, params, params),
    ).rejects.toMatchObject({
      code: "10006",
      message: "The specified bucket does not exist.",
    });
  });

  it.each([
    [
      "is not empty",
      10008,
      "The bucket you tried to delete (app--dev--uploads) is not empty (account acc).",
      "still has objects or incomplete multipart uploads, and Cloudflare deletes only an empty bucket. Delete its objects and abort its uploads, then try again.",
    ],
    [
      "has event notification rules",
      10034,
      "The bucket you tried to delete (app--dev--uploads) still has a notification configuration (account acc).",
      "still has event notification rules, and Cloudflare doesn't delete a bucket that has them. Delete the rules, then try again.",
    ],
  ])(
    "reports a refused delete, and what to do, when the bucket %s",
    async (_, code, answer, message) => {
      mockFetch(() => fail(409, code, answer));

      const error = await bucket
        .delete(key, {} as any)
        .catch((e: unknown) => e);

      expect(ResourceDeletionRefusedError.is(error)).toBe(true);
      expect(error).toMatchObject({
        message: `The bucket app--dev--uploads in the default jurisdiction of the Cloudflare account acc ${message}`,
      });
    },
  );

  it("takes the account from CLOUDFLARE_ACCOUNT_ID", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");

    await expect(bucket.getParams()).resolves.toEqual({
      ...params,
      AccountId: "acc",
    });
  });

  describe("a requested replace", () => {
    beforeEach(() => {
      vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
    });

    it("fails, and names the flag that allows it", async () => {
      await expect(
        createPlan({
          app: "app",
          stage: "test",
          resources: [bucket],
          state: stateWith(bucket, params),
          driftDetection: false,
          deploymentId: "app:prod",
          overrides: {
            replace: [{ id: "cloudflare:r2-bucket:bucket:uploads" }],
          },
        }),
      ).rejects.toThrow(
        "cloudflare:r2-bucket:bucket:uploads: Replacing this R2 bucket deletes it and creates it again. Cloudflare deletes only an empty bucket, so the replace fails while the bucket has objects or incomplete multipart uploads. Delete its objects and abort its uploads first. To replace it, pass --override-loss-protection cloudflare:r2-bucket:bucket:uploads with --replace.",
      );
    });

    it("is planned with --override-loss-protection", async () => {
      const plan = await createPlan({
        app: "app",
        stage: "test",
        resources: [bucket],
        state: stateWith(bucket, params),
        driftDetection: false,
        deploymentId: "app:prod",
        overrides: {
          replace: [{ id: "cloudflare:r2-bucket:bucket:uploads" }],
          overrideLossProtection: ["cloudflare:r2-bucket:bucket:uploads"],
        },
      });

      expect(plan.nodes[0]).toMatchObject({
        id: "cloudflare:r2-bucket:bucket:uploads",
        decision: "replace",
        replaceFields: [{ requested: true, known: true }],
      });
    });

    it("is refused only when requested", () => {
      const rejectChange = R2Bucket.rejectChange!;
      expect(
        rejectChange(params as any, params as any, {
          replace: true,
          requested: true,
        }),
      ).toBe(
        "Replacing this R2 bucket deletes it and creates it again. Cloudflare deletes only an empty bucket, so the replace fails while the bucket has objects or incomplete multipart uploads. Delete its objects and abort its uploads first.",
      );
      expect(
        rejectChange(params as any, params as any, { replace: true }),
      ).toBeUndefined();
      expect(
        rejectChange(params as any, params as any, { replace: false }),
      ).toBeUndefined();
    });
  });
});

function stateWith(resource: { id: string; type: string }, params: object) {
  const record = {
    version: 1,
    id: resource.id,
    type: resource.type,
    provider: "@notation/cloudflare/resources",
    config: {},
    params,
    output: params,
    dependsOn: [],
    lastOperation: "create" as const,
    lastOperationAt: "2026-11-15T00:00:00.000Z",
  } as any;
  return {
    get: async (id: string) => (id === resource.id ? record : undefined),
    values: async () => [record],
  };
}

describe("an R2Bucket create that stopped after Cloudflare made the bucket", () => {
  let runtime: NodeDurableRuntime;

  beforeEach(() => {
    runtime = new NodeDurableRuntime({
      deployment: { app: "app", stage: "dev" },
      databasePath: ":memory:",
    });
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  });

  afterEach(() => {
    runtime.close();
  });

  async function deploy(executionId: string, events: ReconcilerEvent[]) {
    const { resources } = await collectResourceGraph(
      () =>
        new R2Bucket("bucket:uploads", {
          config: {
            BucketName: params.BucketName,
            Jurisdiction: params.Jurisdiction,
            StorageClass: params.StorageClass,
          },
        }),
      { scope: { app: "app", stage: "dev" } },
    );
    await runtime.run(
      createNotationRouter({
        resources,
        registry: createResourceRegistry([R2Bucket]),
        emit: (event) => void events.push(event),
        state: runtime.state,
        lease: keepDeploymentHold({
          storeClient: runtime.storeClient,
          deploymentId: runtime.deploymentId,
          executionId,
        }),
      }),
      { workflowId: "deploy", executionId },
    );
  }

  /**
   * Answers as Cloudflare does, with a create that succeeds. The read after
   * it fails, and so does the first deploy.
   */
  async function deployWithFailedRead() {
    let exists = false;
    let refusedReads = 0;
    mockFetch((call) => {
      if (call.method === "POST") {
        exists = true;
        return ok({});
      }
      if (exists && refusedReads > 0) {
        refusedReads -= 1;
        return fail(403, 10000, "Authentication error");
      }
      return exists
        ? ok({ name: params.BucketName, storage_class: "Standard" })
        : noSuchBucket();
    });

    // The check that the name is free, and the create, pass.
    refusedReads = 1;
    await expect(deploy("first", [])).rejects.toThrow("Authentication error");
    calls = [];
  }

  it("finishes the read on the next deploy, and does not create or take over the bucket", async () => {
    await deployWithFailedRead();
    expect(
      await runtime.state.get("cloudflare:r2-bucket:bucket:uploads"),
    ).toMatchObject({
      lastOperation: "create",
      needsRead: true,
    });

    const events: ReconcilerEvent[] = [];
    await deploy("second", events);

    expect(new Set(calls.map((call) => call.method))).toEqual(new Set(["GET"]));
    expect(events).not.toContainEqual(
      expect.objectContaining({ operation: "create" }),
    );
    const record = await runtime.state.get(
      "cloudflare:r2-bucket:bucket:uploads",
    );
    expect(record).toMatchObject({
      lastOperation: "create",
      params: { BucketName: params.BucketName, StorageClass: "Standard" },
    });
    expect(record!.needsRead).toBeUndefined();
  });

  it("takes the bucket over on the next deploy if the create was not recorded, though the create refuses an existing bucket", async () => {
    await deployWithFailedRead();
    await forgetCreate(runtime, "cloudflare:r2-bucket:bucket:uploads");

    const events: ReconcilerEvent[] = [];
    await deploy("second", events);

    // A create would fail, as its check finds the bucket.
    expect(calls.map((call) => call.method)).not.toContain("POST");
    expect(events).toContainEqual(
      expect.objectContaining({
        resourceId: "cloudflare:r2-bucket:bucket:uploads",
        operation: "create",
        status: "success",
        reason: "taken-over",
      }),
    );
    expect(
      await runtime.state.get("cloudflare:r2-bucket:bucket:uploads"),
    ).toMatchObject({
      lastOperation: "create",
      params: { BucketName: params.BucketName, StorageClass: "Standard" },
    });
  });
});
