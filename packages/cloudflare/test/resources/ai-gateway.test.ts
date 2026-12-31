import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiGateway, AiGatewayCustomDomain } from "src/resources/ai-gateway";
import { calls, fail, mockFetch, ok } from "../mock-api";

const key = { AccountId: "acc", GatewayId: "shop" };
const params = {
  CacheInvalidateOnUpdate: false,
  CacheTtl: 0,
  CollectLogs: true,
  RateLimitingInterval: 0,
  RateLimitingLimit: 0,
};
const gateway = new AiGateway("gateway", {
  config: { GatewayId: "shop", ...params },
});

/** A gateway as Cloudflare returns it, with null for what was never set. */
const live = {
  id: "shop",
  cache_invalidate_on_update: false,
  cache_ttl: 0,
  collect_logs: true,
  rate_limiting_interval: 0,
  rate_limiting_limit: 0,
  rate_limiting_technique: null,
  authentication: true,
  log_management: 100000,
  log_management_strategy: "STOP_INSERTING",
  retry_max_attempts: 3,
  store_id: "",
  zdr: false,
  workers_ai_billing_mode: "unified",
};

const notFound = () => fail(404, 7002, "Not Found");
const methods = () => calls.map((call) => call.method);

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("AiGateway", () => {
  it("refuses to take over a gateway, and creates nothing", async () => {
    mockFetch(() => ok(live));

    await expect(gateway.create({ ...key, ...params })).rejects.toThrow(
      "already has an AI Gateway shop",
    );
    expect(methods()).toEqual(["GET"]);
  });

  it("repeats the live settings that the config leaves out", async () => {
    mockFetch(() => ok(live));

    const desired = { ...key, ...params, CacheTtl: 60 };
    await gateway.update(key, desired, desired, {} as any);

    expect(methods()).toEqual(["GET", "PUT"]);
    expect(JSON.parse(calls[1]!.body as string)).toEqual({
      cache_invalidate_on_update: false,
      cache_ttl: 60,
      collect_logs: true,
      rate_limiting_interval: 0,
      rate_limiting_limit: 0,
      authentication: true,
      log_management: 100000,
      log_management_strategy: "STOP_INSERTING",
      retry_max_attempts: 3,
      zdr: false,
      // This one has a known default.
      workers_ai_billing_mode: "postpaid",
    });
  });

  it.each([
    ["lowers LogManagement", { LogManagement: 10000 }, live],
    [
      "changes LogManagementStrategy to DELETE_OLDEST",
      { LogManagementStrategy: "DELETE_OLDEST" as const },
      live,
    ],
    [
      "sets LogManagement to 10000, and the current limit is unknown",
      { LogManagement: 10000 },
      { ...live, log_management: null },
    ],
    [
      "sets LogManagement to 10000, and the current limit is unknown",
      { LogManagement: 10000 },
      { ...live, log_management: undefined },
    ],
    [
      "sets LogManagementStrategy to DELETE_OLDEST, and the current strategy is unknown",
      { LogManagementStrategy: "DELETE_OLDEST" as const },
      { ...live, log_management_strategy: null },
    ],
    [
      "sets LogManagementStrategy to DELETE_OLDEST, and the current strategy is unknown",
      { LogManagementStrategy: "DELETE_OLDEST" as const },
      { ...live, log_management_strategy: undefined },
    ],
    [
      "reports usage to Stripe",
      {},
      { ...live, stripe: { authorization: "x", usage_events: [] } },
    ],
  ])("refuses an update that %s", async (message, change, stored) => {
    mockFetch(() => ok(stored));
    const desired = { ...key, ...params, ...change };

    await expect(
      gateway.update(key, desired, desired, {} as any),
    ).rejects.toThrow(message);
    expect(methods()).toEqual(["GET"]);
  });
});

describe("AiGatewayCustomDomain", () => {
  const domain = new AiGatewayCustomDomain("domain", {
    config: { GatewayId: "shop", Hostname: "ai.example.com", ZoneId: "zone" },
  });
  const domainParams = { ...key, Hostname: "ai.example.com", ZoneId: "zone" };

  it("returns the CNAME target, which no read returns", async () => {
    mockFetch(({ method }) =>
      method === "GET"
        ? notFound()
        : ok({ hostname: "ai.example.com", cname_target: "target.example" }),
    );

    expect(await domain.create(domainParams)).toEqual({
      CnameTarget: "target.example",
    });
  });

  it("refuses to take over a domain of the gateway", async () => {
    mockFetch(() => ok({ hostname: "ai.example.com" }));

    await expect(domain.create(domainParams)).rejects.toThrow(
      "already has the custom domain ai.example.com",
    );
    expect(methods()).toEqual(["GET"]);
  });
});
