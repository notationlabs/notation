import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createPlan, createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph, type BaseResource } from "@notation/resource";
import { EmailRoutingRule } from "src/resources/email-routing";
import {
  FirewallUserAgentRule,
  FirewallZoneLockdown,
} from "src/resources/firewall";
import { NotificationPolicy } from "src/resources/notifications";
import { calls, fail, mockFetch, ok } from "../mock-api";

// The live tests can't test these refusals. They need a second zone or account,
// a plan that allows an active Zone Lockdown rule, or a replace with --replace.

const scope = { app: "shop", stage: "dev" };

let runtime: NodeDurableRuntime;
/** The only resource of the fake account. */
let live: Record<string, unknown> | undefined;
let executions: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  live = undefined;
  executions = 0;
  calls.length = 0;
  mockFetch(({ method, body }) => {
    if (method === "POST" || method === "PUT") {
      live = { id: "one", ...JSON.parse(body as string) };
    }
    return live ? ok(live) : fail(404, 10001, "not_found");
  });
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

type Class = new (id: string, options: { config: any }) => BaseResource;

const declare = (Resource: Class, config: object) =>
  collectResourceGraph(() => void new Resource("subject", { config }), {
    scope,
  });

async function deploy(Resource: Class, config: object) {
  const { resources } = await declare(Resource, config);
  await runHoldingDeployment({
    workflowId: "deploy",
    runtime,
    resources,
    registry: createResourceRegistry([Resource as any]),
    emit: () => {},
    executionId: `deploy-${++executions}`,
  });
}

/** Plans a deploy with `--replace` of the only resource. */
async function planReplace(Resource: Class, config: object) {
  const { resources } = await declare(Resource, config);
  return createPlan({
    ...scope,
    resources,
    state: runtime.state,
    driftDetection: false,
    deploymentId: "shop:dev",
    overrides: { replace: [{ id: resources[0]!.id }] },
  });
}

const changes = () => calls.filter(({ method }) => method !== "GET").length;

const mail = {
  ZoneId: "zone-1",
  RuleName: "Support",
  Matchers: [{ type: "literal", field: "to", value: "Help@example.com" }],
  Actions: [{ type: "drop" }],
};
const userAgent = {
  ZoneId: "zone-1",
  Configuration: { target: "ua", value: "PriceBot/1.0" },
  Mode: "block",
  Description: "Price bot",
};

it.each([
  ["EmailRoutingRule", EmailRoutingRule, mail],
  ["FirewallUserAgentRule", FirewallUserAgentRule, userAgent],
])("keeps a %s in its zone", async (_, Resource, config) => {
  await deploy(Resource, config);
  await expect(
    deploy(Resource, { ...config, ZoneId: "zone-2" }),
  ).rejects.toThrow("can't move to another zone");
  expect(changes()).toBe(1);
});

it("keeps a notification policy in its account", async () => {
  const config = {
    PolicyName: "Certificates",
    AlertType: "universal_ssl_event_type",
    Enabled: true,
    Mechanisms: { email: [{ id: "ops@example.com" }] },
  };
  await deploy(NotificationPolicy, config);
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "other");
  await expect(deploy(NotificationPolicy, config)).rejects.toThrow(
    "can't move to another account",
  );
  expect(changes()).toBe(1);
});

it("refuses --replace of a routing rule, because mail could be lost", async () => {
  await deploy(EmailRoutingRule, mail);
  await expect(planReplace(EmailRoutingRule, mail)).rejects.toThrow(
    "Cloudflare can reject the mail for its address",
  );
});

describe("a Zone Lockdown rule", () => {
  const config = {
    ZoneId: "zone-1",
    Urls: ["shop.example.com/admin*"],
    Configurations: [{ target: "ip", value: "203.0.113.10" }],
  };
  const changed = { ...config, Urls: ["shop.example.com/staff*"] };

  it("changes in place", async () => {
    await deploy(FirewallZoneLockdown, { ...config, Paused: false });
    await deploy(FirewallZoneLockdown, { ...changed, Paused: false });
    expect(live).toMatchObject({ urls: changed.Urls });
  });

  it.each([
    ["Paused", { Paused: true }],
    ["Priority", { Priority: 0 }],
  ])("isn't updated if that would reset its %s", async (name, setting) => {
    await deploy(FirewallZoneLockdown, { ...config, ...setting });
    await expect(
      deploy(FirewallZoneLockdown, { ...changed, ...setting }),
    ).rejects.toThrow(`Cloudflare would reset ${name}`);
    expect(changes()).toBe(1);
  });

  it("isn't turned on if someone paused it in the dashboard", async () => {
    await deploy(FirewallZoneLockdown, config);
    live!.paused = true;
    await expect(deploy(FirewallZoneLockdown, changed)).rejects.toThrow(
      "Cloudflare would reset Paused",
    );
    expect(live).toMatchObject({ paused: true, urls: config.Urls });
  });
});
