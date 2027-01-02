import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { sources } from "@notation/std/resources";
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
let puts: number;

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
  puts = 0;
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
    if (method === "PUT") puts++;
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

async function deploy(
  Resource: any,
  config: object,
  ClientSecret?: () => unknown,
) {
  const { resources } = await collectResourceGraph(
    () => {
      new Resource("thing", {
        config: {
          ...config,
          ...(ClientSecret && { ClientSecret: ClientSecret() }),
        },
      });
    },
    { scope },
  );
  await runHoldingDeployment({
    runtime,
    resources,
    registry: createResourceRegistry([Resource, sources.Env]),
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

const isRefused = (deployed: Promise<void>) =>
  deployed.then(
    () => expect.fail("The deploy should fail"),
    (error: Error) => error.message,
  );

const secret = () => {
  vi.stubEnv("IDP_SECRET", "s3cret");
  return new sources.Env("secret", {
    config: { key: "IDP_SECRET", version: "1" },
  }).credentials.value;
};

const okta = {
  IdentityProviderName: "Okta",
  Type: "oidc",
  Config: { client_id: "c", idp_public_certs: ["A", "B"], force_authn: false },
  ScimConfig: { enabled: true, user_deprovision: false },
};

it("doesn't undo what someone else has made stricter in a login method", async () => {
  await deploy(AccessIdentityProvider, okta);
  const config = {
    client_id: "c",
    idp_public_certs: ["A"],
    force_authn: true,
    email_claim_name: "verified_email",
  };
  const scim_config = { enabled: true, user_deprovision: true };
  Object.assign(live, { config, scim_config });
  const renamed = { ...okta, IdentityProviderName: "Okta 2" };
  await deploy(AccessIdentityProvider, renamed);
  expect(live).toMatchObject({ name: "Okta 2", config, scim_config });
});

it.each([
  ["Config", "config", { force_authn: true }, { client_id: "c2" }],
  ["Config", "config", { email_claim_name: "verified" }, { client_id: "c2" }],
  [
    "ScimConfig",
    "scim_config",
    { user_deprovision: true },
    { seat_deprovision: true },
  ],
] as const)(
  "refuses to change a %s that leaves out a setting that someone else has made",
  async (name, member, theirs, ours) => {
    const config = { ...provider, ScimConfig: { enabled: true } };
    await deploy(AccessIdentityProvider, config);
    Object.assign(live[member], theirs);
    const before = structuredClone(live);
    const changed = { ...config, [name]: { ...config[name], ...ours } };
    const [limit] = Object.keys(theirs);
    expect(await isRefused(deploy(AccessIdentityProvider, changed))).toContain(
      `${name}.${limit}`,
    );
    // Without a change in code, the drift is refused too.
    expect(await isRefused(deploy(AccessIdentityProvider, config))).toContain(
      `${name}.${limit}`,
    );
    expect(live).toEqual(before);

    const added = { ...changed, [name]: { ...changed[name], ...theirs } };
    await deploy(AccessIdentityProvider, added);
    expect(live[member]).toMatchObject({ ...theirs, ...ours });
  },
);

it("removes a setting of a login method that the config has removed, and keeps what it hasn't changed", async () => {
  const Config = { ...okta.Config, support_groups: true };
  await deploy(AccessIdentityProvider, { ...okta, Config });
  live.config.idp_public_certs = ["A"];
  await deploy(AccessIdentityProvider, okta);
  expect(live.config).toEqual({ ...okta.Config, idp_public_certs: ["A"] });
  // Now the plan shows the other certificate as drift, and deploy restores it.
  await deploy(AccessIdentityProvider, okta);
  expect(live.config).toEqual(okta.Config);
});

it("restores an expiry that someone else has removed from a token", async () => {
  const config = { Policies: policies, ExpiresOn: limits.expires_on };
  await deploy(AccountToken, config);
  delete live.expires_on;
  await deploy(AccountToken, {
    ...config,
    Policies: [{ ...policies[0], effect: "deny" }],
  });
  expect(live.expires_on).toBe(limits.expires_on);
});

it("keeps a shorter list of IP ranges when the config adds the other list", async () => {
  const both = ["192.0.2.0/24", "198.51.100.0/24"];
  const config = { Policies: policies, Condition: { requestIp: { in: both } } };
  await deploy(AccountToken, config);
  live.condition = { request_ip: { in: both.slice(0, 1) } };
  const notIn = ["192.0.2.7/32"];
  const requestIp = { in: both, notIn };
  await deploy(AccountToken, { ...config, Condition: { requestIp } });
  expect(live.condition.request_ip).toEqual({
    in: both.slice(0, 1),
    not_in: notIn,
  });
});

it("doesn't update a login method again and again because of SCIM settings that the config leaves out", async () => {
  await deploy(AccessIdentityProvider, provider, secret);
  live.scim_config = scim;
  puts = 0;
  await deploy(AccessIdentityProvider, provider, secret);
  await deploy(AccessIdentityProvider, provider, secret);
  expect(puts).toBe(0);
  expect(live.scim_config).toEqual(scim);
});

it("doesn't undo a limit of a token that someone else has made tighter", async () => {
  const config = {
    Policies: policies,
    Condition: { requestIp: { in: ["192.0.2.0/24"] } },
    ExpiresOn: limits.expires_on,
  };
  await deploy(AccountToken, config);
  const condition = {
    request_ip: { in: ["192.0.2.0/24"], not_in: ["192.0.2.7/32"] },
  };
  const tighter = { condition, expires_on: "2027-06-01T00:00:00Z" };
  Object.assign(live, tighter);
  const Policies = [{ ...policies[0], effect: "deny" }];
  await deploy(AccountToken, { ...config, Policies });
  expect(live).toMatchObject(tighter);
  expect(live.policies[0].effect).toBe("deny");

  // The config changes its own list, and keeps the other one.
  const Condition = { requestIp: { in: ["198.51.100.0/24"] } };
  await deploy(AccountToken, { ...config, Policies, Condition });
  expect(live.condition.request_ip).toEqual({
    in: ["198.51.100.0/24"],
    not_in: ["192.0.2.7/32"],
  });
});

it.each([
  [
    "a token",
    AccountToken,
    { Policies: policies },
    { ExpiresOn: limits.expires_on },
    { expires_on: "2027-06-01T00:00:00Z" },
  ],
  [
    "a login method",
    AccessIdentityProvider,
    provider,
    { ScimConfig: { enabled: false } },
    { scim_config: scim },
  ],
  [
    "a Gateway rule",
    GatewayRule,
    rule,
    { Identity: "x" },
    { identity: "theirs" },
  ],
])(
  "keeps a limit of %s after an update that failed and a return to the old config",
  async (_, R: any, config, added, theirs) => {
    await deploy(R, config);
    Object.assign(live, theirs);
    refusal = "refused";
    await isRefused(deploy(R, { ...config, ...added }));
    refusal = undefined;
    await deploy(R, config);
    expect(live).toMatchObject(theirs);
  },
);

// Older versions recorded the SCIM settings that Cloudflare returned, also if
// the config had none.
it("doesn't turn off SCIM because an older version recorded it", async () => {
  await deploy(AccessIdentityProvider, provider);
  live.scim_config = scim;
  const params = { AccountId: "acc", ...provider, IdentityProviderName: "B" };
  const key = { AccountId: "acc", IdentityProviderId: "id1" };
  const last = { ScimConfig: { identity_update_behavior: "no_action" } };
  const resource = new AccessIdentityProvider("x", { config: provider } as any);
  const update = (patch: object) =>
    resource.update!(key, patch as any, params as any, last as any);

  await update({ IdentityProviderName: "B" });
  expect(live).toMatchObject({ name: "B", scim_config: scim });

  // After an update that failed, the patch names every param.
  await expect(update({ ScimConfig: undefined })).rejects.toThrow("ScimConfig");
  expect(live.scim_config).toEqual(scim);
});
