import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import {
  AccessApplication,
  AccessGroup,
  AccessIdentityProvider,
  AccessMcpPortal,
  AccessPolicy,
} from "src/resources/access";
import { GatewayRule } from "src/resources/gateway";
import { AccountToken } from "src/resources/tokens";
import { fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys against a Cloudflare that forgets what a PUT
// leaves out, except for an API token.

const scope = { app: "shop", stage: "dev" };

let runtime: NodeDurableRuntime;
let live: any;
let refusal: string | undefined;
let executions: number;
let writes: number;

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
  writes = 0;
  mockFetch(({ method, url, body }) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith("/permission_groups")) {
      const scopes = ["com.cloudflare.api.account"];
      return ok([{ id: "g1", name: "Workers", scopes, is_selectable: true }]);
    }
    if (method === "POST" || method === "PUT") {
      if (refusal) return fail(400, 1, refusal);
      writes++;
      const keeps = pathname.includes("/tokens");
      live = {
        ...(keeps && live),
        ...JSON.parse(body as string),
        id: live?.id ?? "id1",
        uid: "id1",
        aud: "aud",
        value: "cfat_new",
      };
      return ok(live);
    }
    if (!live) {
      const isList = /\/(apps|policies|groups|portals|rules)$/.test(pathname);
      return isList ? ok([]) : fail(404, 1, "not found");
    }
    return ok(live);
  });
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function deploy(Resource: any, config: object, options: object = {}) {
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
    ...options,
  });
}

const refused = (deployed: Promise<void>) =>
  deployed.then(
    () => expect.fail("The deploy should fail"),
    (error: Error) => error.message,
  );

const everyone = [{ everyone: {} }];
const email = { email: { email: "ana@example.com" } };
const allow = {
  effect: "allow",
  permissionGroups: ["Workers"],
  resources: { "com.cloudflare.api.account.acc": "*" },
};
const deny = { ...allow, effect: "deny" };
const liveDeny = {
  effect: "deny",
  permission_groups: [{ id: "g1", name: "Workers" }],
  resources: allow.resources,
};
const policy = { PolicyName: "a", Decision: "allow", Include: everyone };
const group = { GroupName: "a", Include: everyone };
const provider = {
  IdentityProviderName: "a",
  Type: "oidc",
  Config: { client_id: "c" },
};
const rule = {
  RuleName: "a",
  Action: "allow",
  Enabled: true,
  Filters: ["dns"],
};
const token = { Policies: [allow] };
const app = { AppName: "a", Type: "self_hosted", Domain: "a.example.com" };
const later = "2031-01-01T00:00:00Z";

/** The resource, its config, a rename, what someone else sets, its name in the
 * error, and the same setting in the config if the config can have it. */
type Case = [any, any, object, () => object, string, object?];

const cases: Record<string, Case> = {
  "an Exclude rule of a policy": [
    AccessPolicy,
    policy,
    { PolicyName: "b" },
    () => ({ exclude: [email] }),
    "Exclude",
    { Exclude: [email] },
  ],
  "another Exclude rule of a policy": [
    AccessPolicy,
    { ...policy, Exclude: [{ email: { email: "ben@example.com" } }] },
    { PolicyName: "b" },
    () => ({ exclude: [...live.exclude, email] }),
    "Exclude",
    { Exclude: [{ email: { email: "ben@example.com" } }, email] },
  ],
  "the approval of a policy": [
    AccessPolicy,
    policy,
    { PolicyName: "b" },
    () => ({ approval_required: true }),
    "ApprovalRequired",
  ],
  "a Require rule of a group": [
    AccessGroup,
    group,
    { GroupName: "b" },
    () => ({ require: [email] }),
    "Require",
    { Require: [email] },
  ],
  "the SCIM settings of a login method": [
    AccessIdentityProvider,
    provider,
    { IdentityProviderName: "b" },
    () => ({ scim_config: { enabled: true, user_deprovision: true } }),
    "ScimConfig",
    { ScimConfig: { enabled: true, user_deprovision: true } },
  ],
  "a limit in Config of a login method": [
    AccessIdentityProvider,
    provider,
    { IdentityProviderName: "b" },
    () => ({ config: { ...live.config, email_claim_name: "verified" } }),
    "Config.email_claim_name",
    { Config: { client_id: "c", email_claim_name: "verified" } },
  ],
  "a setting of a login method that notation doesn't know": [
    AccessIdentityProvider,
    provider,
    { IdentityProviderName: "b" },
    () => ({ config: { ...live.config, only_verified: true } }),
    "Config.only_verified",
  ],
  "the Identity of a Gateway rule": [
    GatewayRule,
    rule,
    { RuleName: "b" },
    () => ({ identity: "theirs" }),
    "Identity",
    { Identity: "theirs" },
  ],
  "a setting in RuleSettings of a Gateway rule": [
    GatewayRule,
    { ...rule, RuleSettings: { block_reason: "ours" } },
    { RuleName: "b" },
    () => ({
      rule_settings: {
        ...live.rule_settings,
        check_session: { enforce: true, duration: "1h" },
      },
    }),
    "RuleSettings.check_session.enforce",
  ],
  "the expiry of a token": [
    AccountToken,
    token,
    {
      Policies: [{ ...allow, resources: { "com.cloudflare.api.user.u": "*" } }],
    },
    () => ({ expires_on: later }),
    "ExpiresOn",
    { ExpiresOn: later },
  ],
  "a list of IP ranges of a token": [
    AccountToken,
    { ...token, Condition: { requestIp: { in: ["192.0.2.0/24"] } } },
    { ExpiresOn: later },
    () => ({
      condition: {
        request_ip: { in: ["192.0.2.0/24"], not_in: ["192.0.2.7/32"] },
      },
    }),
    "Condition.requestIp.notIn",
  ],
  "a policy of a token that denies": [
    AccountToken,
    token,
    { ExpiresOn: later },
    () => ({ policies: [...live.policies, liveDeny] }),
    'Policies with the effect "deny"',
    { Policies: [allow, deny] },
  ],
  "the allowed login methods of an application": [
    AccessApplication,
    app,
    { AppName: "b" },
    () => ({ allowed_idps: ["idp"] }),
    "AllowedIdps",
    { AllowedIdps: ["idp"] },
  ],
  "a shorter session of an application": [
    AccessApplication,
    app,
    { AppName: "b" },
    () => ({ session_duration: "1h" }),
    "SessionDuration",
    { SessionDuration: "1h" },
  ],
  "the secure web gateway of an MCP portal": [
    AccessMcpPortal,
    { McpPortalId: "p", McpPortalName: "a", Hostname: "mcp.example.com" },
    { McpPortalName: "b" },
    () => ({ secure_web_gateway: true }),
    "SecureWebGateway",
    { SecureWebGateway: true },
  ],
};

const named = Object.entries(cases).map(([name, c]) => [name, ...c] as const);

it.each(named)(
  "refuses an update that would remove %s",
  async (_, R, config, change, theirs, name, ours) => {
    await deploy(R, config);
    Object.assign(live, theirs());
    const before = structuredClone(live);
    writes = 0;
    const changed = { ...config, ...change };

    expect(await refused(deploy(R, changed))).toContain(name);
    // Neither these deploys nor the one that Cloudflare refuses may record the
    // setting as one of the code.
    await deploy(R, config).catch(() => {});
    await deploy(R, config, { driftDetection: false }).catch(() => {});
    refusal = "refused";
    if (ours) await deploy(R, { ...config, ...ours }).catch(() => {});
    refusal = undefined;
    await deploy(R, config).catch(() => {});
    expect(await refused(deploy(R, changed))).toContain(name);
    expect(writes).toBe(0);
    expect(live).toEqual(before);
  },
);

it.each(named.filter(([, , , , , , ours]) => ours))(
  "removes %s when the code removes it",
  async (_, R, config, change, theirs, __, ours) => {
    await deploy(R, { ...config, ...ours });
    const before = structuredClone(live);
    await deploy(R, { ...config, ...change });
    expect(live).not.toMatchObject(before);
    // The next update of something else works too.
    await deploy(R, config);
  },
);
