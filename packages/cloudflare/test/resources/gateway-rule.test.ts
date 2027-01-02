import { beforeEach, expect, it, vi } from "vitest";
import {
  GatewayRule,
  type GatewayRuleCreateParams,
} from "src/resources/gateway/gateway-rule";
import { calls, fail, mockFetch, ok } from "../mock-api";

const key = { AccountId: "account", RuleId: "r1" };
const params = {
  AccountId: "account",
  RuleName: "Block malware",
  Action: "block" as const,
  Enabled: false,
  Filters: ["http" as const],
};
const headers = { add_headers: { "X-Token": ["s3cret-value"] } };
const live = {
  id: "r1",
  name: "Block malware",
  action: "block",
  enabled: false,
  filters: ["http"],
  precedence: 7000,
  traffic: "",
  rule_settings: {
    ...headers,
    block_page_enabled: false,
    new_setting: true,
    block_reason: "Old reason",
  },
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account");
  calls.length = 0;
});

const { AccountId: _, ...config } = params;
const rule = (rest: object = {}) =>
  new GatewayRule("rule", { config: { ...config, ...rest } });
const update = (desired: GatewayRuleCreateParams) =>
  rule().update(key, desired, desired, {} as any);
const sent = () =>
  JSON.parse(calls.find(({ method }) => method === "PUT")!.body as string);

it("reads neither the headers nor the precedence that Cloudflare chose", async () => {
  mockFetch(() => ok(live));
  const output = await rule().read(key, undefined, params);
  expect(JSON.parse(JSON.stringify(output))).toEqual({
    ...key,
    ...params,
    RuleSettings: { block_reason: "Old reason" },
  });
});

it("sends back what the config leaves out", async () => {
  mockFetch(() => ok(live));
  await update(params);
  expect(sent()).toEqual({
    name: "Block malware",
    action: "block",
    enabled: false,
    filters: ["http"],
    precedence: 7000,
    rule_settings: {
      ...headers,
      new_setting: true,
      block_reason: "Old reason",
    },
  });
});

it("clears what the config has removed", async () => {
  mockFetch(() => ok({ ...live, traffic: "old", identity: "theirs" }));
  const removed = { RuleSettings: undefined, Traffic: undefined };
  const last = { RuleSettings: { block_reason: "Old" }, Traffic: "old" };
  await rule().update(key, removed as any, params as any, last as any);
  expect(sent()).toMatchObject({
    identity: "theirs",
    rule_settings: { ...headers, new_setting: true },
  });
  expect(sent()).not.toHaveProperty("traffic");
  expect(sent().rule_settings).not.toHaveProperty("block_reason");
});

it("prefers the settings and the precedence of config", async () => {
  mockFetch(() => ok(live));
  const RuleSettings = { block_page_enabled: true };
  await update({ ...params, Precedence: 1, RuleSettings });
  expect(sent()).toMatchObject({
    precedence: 1,
    rule_settings: { ...headers, block_page_enabled: true },
  });
});

it("hides a header value that an error repeats", async () => {
  mockFetch(({ method }) =>
    method === "PUT"
      ? fail(400, 2050, "invalid header s3cret-value")
      : ok(live),
  );
  const error = await update(params).catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(Error);
  expect(String(error)).toContain("invalid header");
  expect(String(error)).not.toContain("s3cret-value");
});

it.each(["add_headers", "set_headers"])("refuses %s in config", (name) => {
  expect(() =>
    rule({ RuleSettings: { [name]: { "X-Token": ["s3cret-value"] } } }),
  ).toThrow("doesn't manage add_headers and set_headers");
});

it("compares expiry times as moments", async () => {
  const Expiration = { expires_at: "2031-01-31T18:00:00Z" };
  mockFetch(() =>
    ok({
      ...live,
      expiration: { expires_at: "2031-01-31T18:00:00.000000Z", expired: false },
    }),
  );
  const output = await rule().read(key, undefined, { ...params, Expiration });
  expect(output).toMatchObject({ Expiration });
});
