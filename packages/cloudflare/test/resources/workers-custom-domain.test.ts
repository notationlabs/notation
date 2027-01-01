import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { WorkersCustomDomain } from "src/resources/workers-routing";
import { calls, fail, mockFetch, ok } from "../mock-api";

const domain = {
  id: "domain-1",
  hostname: "shop.example.com",
  service: "theirs",
  enabled: true,
  previews_enabled: false,
};
const key = { AccountId: "account", CustomDomainId: domain.id };
const params = {
  AccountId: "account",
  Hostname: domain.hostname,
  Script: "mine",
};

let live: typeof domain | undefined;

const resource = new WorkersCustomDomain("shop", {
  config: { Hostname: domain.hostname, Script: "mine" },
});

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  calls.length = 0;
  live = domain;
  mockFetch(({ method, url }) => {
    if (method === "GET" && url.includes("?")) {
      return Response.json({
        success: true,
        errors: [],
        result: live ? [live] : [],
        result_info: { page: 1, per_page: 20, count: 1, total_count: 1 },
      });
    }
    if (method === "PUT") return ok({ ...domain, service: "mine" });
    return live
      ? ok(live)
      : fail(404, 100114, `Origin '${domain.id}' not found.`);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const writes = () =>
  calls.filter(({ method }) => method !== "GET").map(({ method }) => method);

it.each(["theirs", "mine"])(
  "doesn't take over an existing custom domain of the Worker %s",
  async (service) => {
    live = { ...domain, service };
    await expect(resource.create(params)).rejects.toThrow(
      `already a custom domain of the Worker ${service}`,
    );
    expect(writes()).toEqual([]);
  },
);

it("attaches a free host name without an override", async () => {
  live = undefined;
  expect(await resource.create(params)).toEqual({ CustomDomainId: domain.id });
  const put = calls.find(({ method }) => method === "PUT");
  expect(JSON.parse(put!.body as string)).toEqual({
    hostname: domain.hostname,
    service: "mine",
    enabled: true,
    previews_enabled: false,
  });
});

it("leaves a custom domain that was moved to another Worker on delete", async () => {
  await resource.delete(key, { ...key, ...params });
  expect(writes()).toEqual([]);
});

it("deletes its own custom domain, and accepts one that is gone", async () => {
  live = { ...domain, service: "mine" };
  await resource.delete(key, { ...key, ...params });
  expect(writes()).toEqual(["DELETE"]);

  live = undefined;
  await resource.delete(key, { ...key, ...params });
  expect(writes()).toEqual(["DELETE"]);
});
