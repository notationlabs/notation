import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeDurableRuntime, createNotationRouter } from "@notation/core";
import { keepDeploymentHold } from "@notation/reconciler/durable";
import {
  createResourceRegistry,
  type ReconcilerEvent,
} from "@notation/reconciler";
import {
  collectResourceGraph,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { R2Bucket } from "src/resources/r2/r2-bucket";
import { R2CustomDomain } from "src/resources/r2/r2-custom-domain";

type Call = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
};
let calls: Call[];

function mockFetch(respond: (call: Call) => Response) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const call = {
      method: init?.method ?? "GET",
      url: String(url),
      headers: Object.fromEntries(new Headers(init?.headers)),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return respond(call);
  });
}

const ok = (result: unknown = null) =>
  Response.json({ success: true, errors: [], result });

// The messages that Cloudflare sends with each code. The blueprint's errors
// are matched by these messages.
const messages: Record<number, string> = {
  10001: "We encountered an internal error. Please try again.",
  10006: "The specified bucket does not exist.",
  10052: "Domain already in use.",
  10053: "Domain not found.",
  10056: "DNS record for this domain already exists on zone.",
};

const fail = (status: number, code: number) =>
  Response.json(
    {
      success: false,
      errors: [{ code, message: messages[code] ?? "failed" }],
      result: null,
    },
    { status },
  );

const CUSTOM_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/r2/buckets/assets/domains/custom";

const key = {
  AccountId: "acc",
  BucketName: "assets",
  Jurisdiction: "eu" as const,
  Domain: "cdn.example.com",
};
const params = { ...key, ZoneId: "zone", Enabled: true };

const config = { Domain: "cdn.example.com", ZoneId: "zone", Enabled: true };
const domain = new R2CustomDomain("cdn", {
  config,
  dependencies: {} as any,
});

beforeEach(() => {
  calls = [];
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("R2CustomDomain", () => {
  it("attaches the domain to the bucket, in the bucket's jurisdiction", async () => {
    mockFetch(() => ok({ domain: "cdn.example.com" }));

    await domain.create({ ...params, MinTLS: "1.2" });

    expect(calls).toEqual([
      {
        method: "POST",
        url: CUSTOM_URL,
        headers: expect.objectContaining({ "cf-r2-jurisdiction": "eu" }),
        body: {
          domain: "cdn.example.com",
          zoneId: "zone",
          enabled: true,
          minTLS: "1.2",
        },
      },
      {
        method: "GET",
        url: `${CUSTOM_URL}/cdn.example.com`,
        headers: expect.objectContaining({ "cf-r2-jurisdiction": "eu" }),
        body: undefined,
      },
    ]);
  });

  describe("waiting for the certificate after the attach", () => {
    const now = new Date("2026-01-01T00:00:00Z").getTime();
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(now);
    });
    afterEach(() => vi.useRealTimers());

    function respondWithSsl(state: string | Response) {
      mockFetch((call) => {
        if (call.method === "POST") return ok({ domain: "cdn.example.com" });
        if (state instanceof Response) return state;
        return ok({ domain: "cdn.example.com", status: { ssl: state } });
      });
    }

    const methods = () => calls.map((call) => call.method);

    it.each(["initializing", "pending"])(
      "reports the attach as pending while the certificate is %s, with the time of the attach",
      async (state) => {
        respondWithSsl(state);

        const error = await domain.create(params).catch((e: unknown) => e);

        expect(ResourceOperationPendingError.is(error)).toBe(true);
        expect(error).toMatchObject({
          retryAfterMs: 30_000,
          callbackContext: { AttachedAt: now },
        });
        expect(methods()).toEqual(["POST", "GET"]);
      },
    );

    it("checks the certificate without attaching again on a later attempt", async () => {
      respondWithSsl("pending");
      const context = { AttachedAt: now - 60_000 };

      await expect(domain.create(params, context)).rejects.toMatchObject({
        callbackContext: context,
      });
      expect(methods()).toEqual(["GET"]);
    });

    it("completes the attach when the certificate is active", async () => {
      respondWithSsl("active");

      await expect(
        domain.create(params, { AttachedAt: now - 60_000 }),
      ).resolves.toBeUndefined();
    });

    it.each(["error", "deactivated", "unknown"])(
      "completes the attach when the certificate is %s",
      async (state) => {
        respondWithSsl(state);

        await expect(domain.create(params)).resolves.toBeUndefined();
      },
    );

    it("completes the attach when the read of the certificate fails", async () => {
      respondWithSsl(fail(500, 10000));

      await expect(domain.create(params)).resolves.toBeUndefined();
      expect(methods()).toEqual(["POST", "GET"]);
    });

    it("completes the attach 10 minutes after it, whatever the state of the certificate", async () => {
      respondWithSsl("pending");

      await expect(
        domain.create(params, { AttachedAt: now - 10 * 60 * 1000 }),
      ).resolves.toBeUndefined();
      expect(calls).toEqual([]);
    });
  });

  it("fails an attach of a domain that is already attached, with a message", async () => {
    mockFetch(() => fail(409, 10052));

    await expect(domain.create(params)).rejects.toThrow(
      "The domain is already attached to an R2 bucket in this jurisdiction of the account.",
    );
  });

  it("fails an attach that Cloudflare refuses with an internal error, rather than reporting it as unknown", async () => {
    mockFetch(() => fail(500, 10001));

    const attach = domain.create({ ...params, Ciphers: ["NOT-A-CIPHER"] });

    await expect(attach).rejects.toThrow(
      /a cipher name that it doesn't support/,
    );
    await expect(attach).rejects.not.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("says that an update that Cloudflare refuses with an internal error may have changed Enabled", async () => {
    mockFetch(() => fail(500, 10001));

    await expect(
      domain.update!(
        key,
        {} as any,
        { ...params, Enabled: false, Ciphers: ["NOT-A-CIPHER"] },
        {} as any,
      ),
    ).rejects.toThrow(
      /a cipher name that it doesn't support\. It may still have applied Enabled/,
    );
  });

  it("reports an attach to a bucket that Cloudflare answers is missing as pending, without a callback context, and attaches on the next attempt", async () => {
    let missing = true;
    mockFetch((call) => {
      if (call.method === "POST") return missing ? fail(404, 10006) : ok({});
      return ok({ domain: "cdn.example.com", status: { ssl: "active" } });
    });

    const error = await domain.create(params).catch((e: unknown) => e);
    expect(ResourceOperationPendingError.is(error)).toBe(true);
    expect(error).toMatchObject({
      message:
        "Cloudflare answers that the bucket assets doesn't exist, which it can for a few seconds after the bucket's create.",
      retryAfterMs: 2_000,
      callbackContext: undefined,
    });

    missing = false;
    await domain.create(params);
    expect(calls.map((call) => call.method)).toEqual(["POST", "POST", "GET"]);
  });

  it("reports an attach that got another server error as unknown", async () => {
    mockFetch(() => fail(502, 10000));

    await expect(domain.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("refuses ciphers with MinTLS 1.3 without calling Cloudflare", async () => {
    mockFetch(() => ok());
    const tls13 = {
      ...params,
      MinTLS: "1.3" as const,
      Ciphers: ["ECDHE-RSA-AES128-GCM-SHA256"],
    };

    await expect(domain.create(tls13)).rejects.toThrow(
      "A custom domain with MinTLS 1.3 can't set Ciphers",
    );
    await expect(
      domain.update!(key, {} as any, tls13, {} as any),
    ).rejects.toThrow("A custom domain with MinTLS 1.3 can't set Ciphers");
    expect(calls).toEqual([]);
  });

  it("reports an update that Cloudflare answers has no bucket as pending, without a callback context, and sends it on the next attempt", async () => {
    let missing = true;
    mockFetch(() => (missing ? fail(404, 10006) : ok({})));

    const error = await domain.update!(key, {} as any, params, {} as any).catch(
      (e: unknown) => e,
    );
    expect(ResourceOperationPendingError.is(error)).toBe(true);
    expect(error).toMatchObject({
      retryAfterMs: 2_000,
      callbackContext: undefined,
    });

    missing = false;
    await domain.update!(key, {} as any, params, {} as any);
    expect(calls.map((call) => call.method)).toEqual(["GET", "GET", "PUT"]);
  });

  it("sends every param in an update, and an empty cipher list when the ciphers are left out", async () => {
    mockFetch(() => ok({ domain: "cdn.example.com" }));

    const update = { ...params, Enabled: false, MinTLS: "1.2" as const };
    await domain.update!(key, { Enabled: false } as any, update, {} as any);

    expect(calls).toEqual([
      expect.objectContaining({ method: "GET" }),
      {
        method: "PUT",
        url: `${CUSTOM_URL}/cdn.example.com`,
        headers: expect.objectContaining({ "cf-r2-jurisdiction": "eu" }),
        body: { enabled: false, minTLS: "1.2", ciphers: [] },
      },
    ]);
  });

  it("sends back the ciphers that someone set outside deploy", async () => {
    const ciphers = ["ECDHE-RSA-AES128-GCM-SHA256"];
    mockFetch(() => ok({ domain: "cdn.example.com", ciphers }));
    const sent = async (patch: object, params: any) => {
      await domain.update!(key, patch as any, params, {} as any);
      return calls.at(-1)!.body;
    };

    expect(await sent({}, params)).toMatchObject({ ciphers });
    expect(await sent({ Ciphers: undefined }, params)).toMatchObject({
      ciphers: [],
    });
    // Cloudflare refuses ciphers with this version.
    expect(await sent({}, { ...params, MinTLS: "1.3" })).toMatchObject({
      ciphers: [],
    });
  });

  it("reads the domain and its status", async () => {
    mockFetch(() =>
      ok({
        domain: "cdn.example.com",
        enabled: true,
        zoneId: "zone",
        zoneName: "example.com",
        status: { ssl: "pending", ownership: "active" },
      }),
    );

    expect(await domain.read!(key)).toEqual({
      ...key,
      ZoneId: "zone",
      ZoneName: "example.com",
      Enabled: true,
      Status: { ssl: "pending", ownership: "active" },
    });
    expect(calls[0]!.url).toBe(`${CUSTOM_URL}/cdn.example.com`);
  });

  it.each([
    ["a domain that isn't attached", 10053],
    ["the domain of a missing bucket", 10006],
  ])("reads %s as not found", async (_, code) => {
    mockFetch(() => fail(404, code));

    await expect(domain.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it.each([
    ["the domain of a missing bucket", 404, 10006],
    ["a domain that another bucket has", 409, 10052],
  ])("deletes %s without an error", async (_, status, code) => {
    mockFetch(() => fail(status, code));

    await expect(domain.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it.each(["CDN.example.com", "*.example.com", "cdn.example.com.", "cdn"])(
    "rejects the domain %s when it is declared",
    (Domain) => {
      expect(
        () =>
          new R2CustomDomain("cdn", {
            config: { ...config, Domain },
            dependencies: {} as any,
          }),
      ).toThrow("A custom domain must be a lower-case host name");
    },
  );

  it.each([
    [["ecdhe-rsa-aes128-gcm-sha256"], "A cipher name must be an upper-case"],
    [["TLS_AES_128_GCM_SHA256"], "A cipher name must be an upper-case"],
    [[], "Leave Ciphers out"],
    [
      ["ECDHE-RSA-AES128-GCM-SHA256", "ECDHE-RSA-AES128-GCM-SHA256"],
      "more than once",
    ],
  ])("rejects the ciphers %j when they are declared", (Ciphers, message) => {
    expect(
      () =>
        new R2CustomDomain("cdn", {
          config: { ...config, Ciphers },
          dependencies: {} as any,
        }),
    ).toThrow(message);
  });

  it("refuses to remove MinTLS, which Cloudflare can't unset, unless the domain is replaced", () => {
    const rejectChange = R2CustomDomain.rejectChange!;
    const previous = { ...params, MinTLS: "1.2" as const };

    expect(rejectChange(previous, params, { replace: false })).toBe(
      'Cloudflare can\'t remove MinTLS from the custom domain cdn.example.com. Set MinTLS back to 1.2, or set it to another version. "1.0" allows every TLS version.',
    );
    expect(rejectChange(previous, params, { replace: true })).toBeUndefined();
    expect(
      rejectChange(previous, { ...params, MinTLS: "1.3" }, { replace: false }),
    ).toBeUndefined();
    expect(
      rejectChange(previous, undefined, { replace: false }),
    ).toBeUndefined();
  });
});

describe("a deploy that creates an R2CustomDomain", () => {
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

  const BUCKETS_URL =
    "https://api.cloudflare.com/client/v4/accounts/acc/r2/buckets";

  /**
   * Mocks R2 so that the bucket and the domain exist once they are created,
   * and the domain's certificate is in the state that `ssl` returns. With
   * `bucketLag`, the attach answers that the bucket doesn't exist. With
   * `dnsRecord`, it answers that the zone has a DNS record for the domain.
   */
  function fakeR2(
    ssl: () => string,
    { bucketLag = false, dnsRecord = false } = {},
  ) {
    let bucket = false;
    let attached = false;
    mockFetch((call) => {
      if (call.url === BUCKETS_URL && call.method === "POST") {
        bucket = true;
        return ok({});
      }
      if (call.url === `${BUCKETS_URL}/assets`) {
        return bucket
          ? ok({ name: "assets", storage_class: "Standard" })
          : fail(404, 10006);
      }
      if (call.url === CUSTOM_URL && call.method === "POST") {
        if (bucketLag) return fail(404, 10006);
        if (dnsRecord) return fail(409, 10056);
        attached = true;
        return ok({ domain: "cdn.example.com" });
      }
      if (call.url === `${CUSTOM_URL}/cdn.example.com`) {
        if (!attached) return fail(404, 10053);
        return ok({
          domain: "cdn.example.com",
          enabled: true,
          zoneId: "zone",
          zoneName: "example.com",
          status: { ssl: ssl(), ownership: "active" },
        });
      }
      throw new Error(`Unexpected call: ${call.method} ${call.url}`);
    });
  }

  async function deploy(
    executionId: string,
    events: ReconcilerEvent[],
    params: { maxOperationAttempts?: number } = {},
  ) {
    const { resources } = await collectResourceGraph(
      () => {
        const bucket = new R2Bucket("bucket", {
          config: {
            BucketName: "assets",
            Jurisdiction: "eu",
            StorageClass: "Standard",
          },
        });
        new R2CustomDomain("cdn", { config, dependencies: { bucket } });
      },
      { scope: { app: "app", stage: "dev" } },
    );
    await runtime.run(
      createNotationRouter({
        resources,
        registry: createResourceRegistry([R2Bucket, R2CustomDomain]),
        emit: (event) => void events.push(event),
        state: runtime.state,
        lease: keepDeploymentHold({
          storeClient: runtime.storeClient,
          deploymentId: runtime.deploymentId,
          executionId,
        }),
      }),
      { workflowId: "deploy", executionId, params },
    );
  }

  it("after the certificate wait, keeps the creating record, and the next deploy records the domain without attaching it again", async () => {
    let ssl = "pending";
    fakeR2(() => ssl);

    await expect(
      deploy("first", [], { maxOperationAttempts: 1 }),
    ).rejects.toThrow(
      "remained pending after 1 attempts, so the resource may exist. The next deploy checks for it",
    );
    expect(
      await runtime.state.get("cloudflare:r2-custom-domain:cdn"),
    ).toMatchObject({
      lastOperation: "creating",
    });

    ssl = "active";
    calls = [];
    const events: ReconcilerEvent[] = [];
    await deploy("second", events);

    // An attach would fail, as the domain is attached already.
    expect(calls).not.toContainEqual(
      expect.objectContaining({ method: "POST", url: CUSTOM_URL }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        resourceId: "cloudflare:r2-custom-domain:cdn",
        operation: "create",
        status: "success",
        reason: "taken-over",
      }),
    );
    expect(
      await runtime.state.get("cloudflare:r2-custom-domain:cdn"),
    ).toMatchObject({
      lastOperation: "create",
      urls: ["https://cdn.example.com"],
      output: { Domain: "cdn.example.com", ZoneName: "example.com" },
    });
  });

  it("while Cloudflare answers that the bucket doesn't exist, fails without reporting that the domain may exist", async () => {
    fakeR2(() => "active", { bucketLag: true });

    const failure = deploy("first", [], { maxOperationAttempts: 1 });

    await expect(failure).rejects.toThrow(
      "Cloudflare answers that the bucket assets doesn't exist, which it can for a few seconds after the bucket's create. Gave up after 1 attempt.",
    );
    await expect(failure).rejects.not.toThrow("may exist");
    expect(
      await runtime.state.get("cloudflare:r2-custom-domain:cdn"),
    ).toBeUndefined();
  });

  it("fails when the zone has a DNS record for the domain, and says to delete the record", async () => {
    fakeR2(() => "active", { dnsRecord: true });

    await expect(deploy("first", [])).rejects.toThrow(
      "The zone already has a DNS record for the domain cdn.example.com. Delete that record, then deploy again.",
    );
    // Deploy doesn't look for a domain to take over.
    expect(calls).not.toContainEqual(
      expect.objectContaining({
        method: "GET",
        url: `${CUSTOM_URL}/cdn.example.com`,
      }),
    );
    expect(
      await runtime.state.get("cloudflare:r2-custom-domain:cdn"),
    ).toBeUndefined();
  });
});
