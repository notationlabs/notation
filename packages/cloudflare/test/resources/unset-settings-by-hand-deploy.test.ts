import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { AccessIdentityProvider } from "src/resources/access";
import { GatewayList, GatewayRule } from "src/resources/gateway";
import { Queue } from "src/resources/queues";
import { AccountToken } from "src/resources/tokens";
import { TunnelConfiguration } from "src/resources/tunnels";
import { fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys against a Cloudflare that forgets what a PUT
// leaves out, except for an API token.

const scope = { app: "shop", stage: "dev" };

let runtime: NodeDurableRuntime;
let live: any;
let refusal: string | undefined;
let executions: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  live = undefined;
  refusal = undefined;
  executions = 0;
  mockFetch(({ method, url, body }) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith("/permission_groups")) {
      const scopes = ["com.cloudflare.api.account"];
      return ok([{ id: "g1", name: "Workers", scopes, is_selectable: true }]);
    }
    if (pathname.endsWith("/items")) {
      return Response.json({
        success: true,
        result: live.items,
        result_info: { total_count: live.items.length },
      });
    }
    if (/\/cfd_tunnel\/\w+$/.test(pathname)) {
      return ok({ id: "t1", remote_config: true, deleted_at: null });
    }
    if (method === "PUT" && refusal) return fail(400, 1, refusal);
    if (method === "POST" || method === "PUT") {
      const keeps = pathname.includes("/tokens");
      live = {
        ...(keeps && live),
        ...JSON.parse(body as string),
        id: "id1",
        queue_id: "id1",
        value: "cfat_new",
      };
    }
    if (!live && pathname.endsWith("/configurations")) {
      return ok({ config: null });
    }
    if (!live && pathname.endsWith("/queues")) return ok([]);
    return live ? ok(live) : fail(404, 1, "not found");
  });
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function deploy(Resource: any, config: object) {
  const { resources } = await collectResourceGraph(
    () => {
      new Resource("thing", { config });
    },
    { scope },
  );
  await runHoldingDeployment({
    runtime,
    resources,
    registry: createResourceRegistry([Resource]),
    emit: () => {},
    executionId: `deploy-${++executions}`,
    workflowId: "deploy",
  });
}

const provider = {
  IdentityProviderName: "Okta",
  Type: "oidc",
  Config: { client_id: "c" },
};
const scim = { enabled: true, user_deprovision: true };
const policies = [
  {
    effect: "allow",
    permissionGroups: ["Workers"],
    resources: { "com.cloudflare.api.account.acc": "*" },
  },
];
const limits = {
  condition: { request_ip: { in: ["192.0.2.0/24"] } },
  expires_on: "2031-01-01T00:00:00Z",
  not_before: "2026-01-01T00:00:00Z",
};
const rule = {
  RuleName: "Block",
  Action: "block",
  Enabled: true,
  Filters: ["dns"],
};

it.each<[string, any, object, object, object]>([
  [
    "the SCIM settings of a login method",
    AccessIdentityProvider,
    provider,
    { scim_config: { ...scim, group_member_deprovision: true } },
    { IdentityProviderName: "Okta 2" },
  ],
  [
    "the limits of an API token",
    AccountToken,
    { Policies: policies },
    limits,
    { Policies: [{ ...policies[0], effect: "deny" }] },
  ],
  [
    "the conditions of a Gateway rule",
    GatewayRule,
    rule,
    {
      identity: 'identity.email == "a@example.com"',
      schedule: { mon: "08:00-12:00" },
      expiration: { expires_at: "2031-01-01T00:00:00Z" },
      rule_settings: { block_reason: "Theirs", new_setting: true },
    },
    { RuleName: "Block 2" },
  ],
  [
    "the description of a Gateway list",
    GatewayList,
    { ListName: "a", Type: "DOMAIN", Items: [{ value: "example.com" }] },
    { description: "theirs" },
    { ListName: "b" },
  ],
  [
    "the origin settings of a tunnel",
    TunnelConfiguration,
    { TunnelId: "t1", Ingress: [{ service: "http_status:404" }] },
    {
      config: {
        ingress: [{ service: "http_status:404" }],
        originRequest: { connectTimeout: 9, bastionMode: true },
      },
    },
    { Ingress: [{ service: "http_status:503" }] },
  ],
])("keeps %s that someone else set", async (_, R, config, theirs, change) => {
  await deploy(R, config);
  Object.assign(live, theirs);
  await deploy(R, { ...config, ...change });
  const { ingress, ...kept } = (theirs as any).config ?? {};
  expect(live).toMatchObject(ingress ? { config: kept } : theirs);
  // The update ran.
  expect(JSON.stringify(live)).toMatch(/2"|"b"|503|deny/);
});

it("removes what the config has removed", async () => {
  const limited = {
    Policies: policies,
    Condition: { requestIp: { in: ["192.0.2.0/24"] } },
    ExpiresOn: limits.expires_on,
  };
  await deploy(AccountToken, limited);
  await deploy(AccountToken, { ...limited, ExpiresOn: undefined });
  expect(live.expires_on).toBeNull();
  expect(live.condition).toEqual(limits.condition);
});

it("turns SCIM off only when the config removes it", async () => {
  await deploy(AccessIdentityProvider, { ...provider, ScimConfig: scim });
  live.scim_config.group_member_deprovision = true;
  await deploy(AccessIdentityProvider, {
    ...provider,
    IdentityProviderName: "Okta 2",
    ScimConfig: scim,
  });
  expect(live.scim_config.group_member_deprovision).toBe(true);
  await deploy(AccessIdentityProvider, provider);
  expect(live).not.toHaveProperty("scim_config");
});

it("doesn't update a login method with a setting that it doesn't know", async () => {
  await deploy(AccessIdentityProvider, provider);
  live.config.only_from_office = "s3cret-office";
  live.config.redirect_url = "https://example.com";
  const error: Error = await deploy(AccessIdentityProvider, {
    ...provider,
    IdentityProviderName: "Okta 2",
  }).then(
    () => expect.fail("The deploy should fail"),
    (error) => error,
  );
  expect(error.message).toContain("doesn't know: only_from_office");
  expect(error.message).not.toContain("s3cret-office");
  expect(live.name).toBe("Okta");
});

it("resets the retention of a queue only when the config removes it", async () => {
  const queue = { QueueName: "jobs" };
  await deploy(Queue, queue);
  live.settings.message_retention_period = 3_600;
  await deploy(Queue, { ...queue, DeliveryDelay: 5 });
  expect(live.settings).toMatchObject({ message_retention_period: 3_600 });
  await deploy(Queue, { ...queue, MessageRetentionPeriod: 7_200 });
  await deploy(Queue, queue);
  expect(live.settings).not.toHaveProperty("message_retention_period");
});

it("names a refused setting, and hides its value", async () => {
  await deploy(GatewayRule, rule);
  live.identity = "their private words";
  refusal = "invalid identity: their private words";
  await expect(
    deploy(GatewayRule, { ...rule, RuleName: "Block 2" }),
  ).rejects.toThrow(/^(?!.*private words).*current value of Identity/s);
});
