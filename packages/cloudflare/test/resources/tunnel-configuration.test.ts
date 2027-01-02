import { beforeEach, expect, it, vi } from "vitest";
import { ResourceNotFoundError } from "@notation/resource";
import { TunnelConfiguration } from "src/resources/tunnels/tunnel-configuration";
import { calls, mockFetch, ok } from "../mock-api";

const key = { AccountId: "account", TunnelId: "t1" };
const last = { service: "http_status:404" };
const rule = { hostname: "app.example.com", service: "http://localhost:8000" };
const config = { TunnelId: "t1", Ingress: [rule, last] };

let tunnel: object;
let live: unknown;

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account");
  calls.length = 0;
  tunnel = { id: "t1", remote_config: true, deleted_at: null };
  live = null;
  mockFetch(({ method, url, body }) => {
    if (!url.includes("/configurations")) return ok(tunnel);
    if (method === "PUT") live = JSON.parse(body as string).config;
    return ok({ tunnel_id: "t1", config: live });
  });
});

const instance = () => new TunnelConfiguration("hostnames", { config });
const create = () => instance().create({ ...key, Ingress: config.Ingress });
const writes = () => calls.filter(({ method }) => method !== "GET");

it.each([null, {}, { ingress: [], "warp-routing": { enabled: false } }])(
  "creates a configuration over the empty one %j",
  async (empty) => {
    live = empty;
    await create();
    expect(writes()).toHaveLength(1);
    expect(live).toEqual({ ingress: [rule, last] });
  },
);

it.each([{ ingress: [last] }, { originRequest: { noTLSVerify: true } }])(
  "doesn't replace the configuration %j, which it didn't make",
  async (existing) => {
    live = existing;
    await expect(create()).rejects.toThrow("already has a configuration");
    expect(writes()).toEqual([]);
  },
);

it.each([
  [{ remote_config: false }, "takes its configuration from cloudflared"],
  [{ remote_config: true, deleted_at: "2026-01-01T00:00:00Z" }, "was deleted"],
])("doesn't configure the tunnel %j", async (found, message) => {
  tunnel = found;
  await expect(create()).rejects.toThrow(message);
  expect(writes()).toEqual([]);
});

it("reads an empty configuration as missing", async () => {
  await expect(instance().read(key)).rejects.toThrow(ResourceNotFoundError);
});

it.each([
  ["http://me:pw@localhost:8000", "http://hidden@localhost:8000"],
  ["http://me:p/w@1@localhost", "http://hidden@localhost"],
  ["http://localhost:8000", "http://localhost:8000"],
])("reads the service %j as %j", async (service, expected) => {
  live = { ingress: [{ ...rule, service }, last] };
  expect(await instance().read(key)).toMatchObject({
    Ingress: [{ ...rule, service: expected }, last],
  });
});

const validate = (Ingress: any) => () =>
  new TunnelConfiguration("hostnames", { config: { TunnelId: "t1", Ingress } });

it.each([
  [[rule], "must match every request"],
  [[last, last], "Only the last rule"],
  [[{ ...rule, service: "http://me:pw@localhost" }, last], "password"],
  [[{ ...rule, service: "http://me:p/w@localhost" }, last], "password"],
  [[{ ...rule, hostname: "App.example.com" }, last], "lowercase"],
])("refuses the ingress %j", (ingress, message) => {
  expect(validate(ingress)).toThrow(message);
});
