import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import {
  AccessApplication,
  AccessGroup,
  AccessMcpPortal,
  AccessPolicy,
} from "src/resources/access";
import { AccessIdentityProvider } from "src/resources/access/access-identity-provider";
import { GatewayRule } from "src/resources/gateway/gateway-rule";
import { AccountToken } from "src/resources/tokens";
import { fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys against a Cloudflare that forgets what a PUT
// leaves out, except for an API token.

const scope = { app: "shop", stage: "dev" };

let runtime: NodeDurableRuntime;
let live: any;
let refusal: string | undefined;
/** The methods that Cloudflare answers with an error, without doing them. */
let broken: string[];
/** Whether reads fail after the next write, as when deploy loses its access. */
let breakReads: boolean;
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
  broken = [];
  breakReads = false;
  executions = 0;
  writes = 0;
  mockFetch(({ method, url, body }) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith("/permission_groups")) {
      const scopes = ["com.cloudflare.api.account"];
      return ok([{ id: "g1", name: "Workers", scopes, is_selectable: true }]);
    }
    // The list that a create reads first still works.
    if (broken.includes(method) && live) return fail(403, 1, "broken");
    if (method === "DELETE") {
      live = undefined;
      return ok({ id: "id1" });
    }
    if (method === "POST" || method === "PUT") {
      if (refusal) return fail(400, 1, refusal);
      writes++;
      if (breakReads) broken = ["GET"];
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

async function deploy(
  Resource: any,
  config: object,
  params: object = {},
  workflowId: "deploy" | "destroy" = "deploy",
) {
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
    workflowId: workflowId as "deploy",
    params,
  });
}

const destroy = (Resource: any, config: object) =>
  deploy(Resource, config, { approval: "all" }, "destroy");

const refused = (deployed: Promise<void>) =>
  deployed.then(
    () => expect.fail("The deploy should fail"),
    (error: Error) => error.message,
  );

/** Deploys code that may be refused, because plan shows the outside setting. */
const mayRefuse = (deployed: Promise<void>, name: string) =>
  deployed.catch((error: Error) => expect(error.message).toContain(name));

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
  "the SSH users of a policy": [
    AccessPolicy,
    policy,
    { PolicyName: "b" },
    () => ({
      connection_rules: {
        ssh: { usernames: ["web"], allow_email_alias: false },
      },
    }),
    "ConnectionRules.ssh.usernames",
    { ConnectionRules: { ssh: { usernames: ["web"] } } },
  ],
  "the SSH capabilities of a policy": [
    AccessPolicy,
    { ...policy, ConnectionRules: { ssh: { usernames: ["web"] } } },
    { PolicyName: "b" },
    () => ({
      connection_rules: {
        ssh: {
          usernames: ["web"],
          allow_email_alias: false,
          capabilities: { shell: true, exec: false, sftp: false },
        },
      },
    }),
    "ConnectionRules.ssh.capabilities.shell",
  ],
  "a rule of a group next to one that Cloudflare writes in another form": [
    AccessGroup,
    { ...group, Exclude: [{ ip: { ip: "192.0.2.1/32" } }] },
    { GroupName: "b" },
    () => ({ exclude: [{ ip: { ip: "192.0.2.1/32" } }, email] }),
    "Exclude",
  ],
  "a rule without values of a policy": [
    AccessPolicy,
    policy,
    { PolicyName: "b" },
    () => ({ require: [{ certificate: {} }] }),
    "Require",
    { Require: [{ certificate: {} }] },
  ],
  "a rule without values of a group": [
    AccessGroup,
    group,
    { GroupName: "b" },
    () => ({ require: [{ certificate: {} }] }),
    "Require",
    { Require: [{ certificate: {} }] },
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
    () => ({ config: { ...live.config, pkce_enabled: true } }),
    "Config.pkce_enabled",
    { Config: { client_id: "c", pkce_enabled: true } },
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
  "the version that turns on the browser controls of a Gateway rule": [
    GatewayRule,
    { ...rule, RuleSettings: { biso_admin_controls: { copy: "disabled" } } },
    { RuleName: "b" },
    () => ({
      rule_settings: {
        biso_admin_controls: { copy: "disabled", version: "v2" },
      },
    }),
    "RuleSettings.biso_admin_controls.version",
  ],
  "an unknown setting inside RuleSettings of a Gateway rule": [
    GatewayRule,
    rule,
    { RuleName: "b" },
    () => ({
      rule_settings: { biso_admin_controls: { new_limit: "disabled" } },
    }),
    "RuleSettings.biso_admin_controls.new_limit",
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
    // Neither these deploys nor the one that Cloudflare refuses may make the
    // setting look like one of the code.
    await mayRefuse(deploy(R, config), name);
    await mayRefuse(deploy(R, config, { driftDetection: false }), name);
    refusal = "refused";
    if (ours) await deploy(R, { ...config, ...ours }).catch(() => {});
    refusal = undefined;
    await mayRefuse(deploy(R, config), name);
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

it.each(named)(
  "refuses an update that would remove %s after a destroy that failed",
  async (_, R, config, change, theirs, name) => {
    await deploy(R, config);
    Object.assign(live, theirs());
    const before = structuredClone(live);
    broken = ["DELETE"];
    await refused(destroy(R, config));
    broken = [];

    await mayRefuse(deploy(R, config), name);
    expect(live).toEqual(before);
    expect(await refused(deploy(R, { ...config, ...change }))).toContain(name);
    expect(live).toEqual(before);
  },
);

it.each(
  named.flatMap(([name, ...rest]) =>
    (["create", "update"] as const).map(
      (write) => [name, write, ...rest] as const,
    ),
  ),
)(
  "refuses an update that would remove %s after a failed read of the %s",
  async (_, write, R, config, change, theirs, name) => {
    const changed = { ...config, ...change };
    const [written, next] =
      write === "create" ? [config, changed] : [changed, config];
    if (write === "update") await deploy(R, config);
    breakReads = true;
    await refused(deploy(R, written));
    breakReads = false;
    broken = [];
    Object.assign(live, theirs());
    const before = structuredClone(live);

    await mayRefuse(deploy(R, written), name);
    expect(live).toEqual(before);
    expect(await refused(deploy(R, next))).toContain(name);
    expect(live).toEqual(before);
  },
);

// An older version of notation recorded limits that the code never had.
it("refuses to remove a limit that only an old state has", async () => {
  live = {
    id: "id1",
    name: "a",
    decision: "allow",
    include: everyone,
    exclude: [email],
  };
  const policies = new AccessPolicy("thing", { config: policy as any });
  const key = { AccountId: "acc", PolicyId: "id1" };
  const params = { ...key, ...policy, PolicyName: "b" };
  const state = { ...key, ...policy, Exclude: [email] };

  await expect(
    policies.update!(
      key,
      { PolicyName: "b" } as any,
      params as any,
      state as any,
    ),
  ).rejects.toThrow("Exclude");
  expect(writes).toBe(0);
});

it("adds the IP ranges of a token again when someone removes them", async () => {
  const Condition = { requestIp: { in: ["192.0.2.0/24"] } };
  await deploy(AccountToken, { ...token, Condition });
  const before = structuredClone(live);
  live.condition = undefined;
  await deploy(AccountToken, { ...token, Condition });
  expect(live).toEqual(before);
});

const ssh = { usernames: ["web"] };

it.each<[string, any, any, () => object]>([
  [
    "DNSSEC validation",
    GatewayRule,
    { ...rule, RuleSettings: { insecure_disable_dnssec_validation: false } },
    () => ({ rule_settings: { insecure_disable_dnssec_validation: true } }),
  ],
  [
    "the action for an untrusted certificate",
    GatewayRule,
    { ...rule, RuleSettings: { block_reason: "ours" } },
    () => ({
      rule_settings: {
        block_reason: "ours",
        untrusted_cert: { action: "pass_through" },
      },
    }),
  ],
  [
    "the SSH users that match an email",
    AccessPolicy,
    { ...policy, ConnectionRules: { ssh } },
    () => ({ connection_rules: { ssh: { ...ssh, allow_email_alias: true } } }),
  ],
  [
    "the SSH capabilities",
    AccessPolicy,
    {
      ...policy,
      ConnectionRules: { ssh: { ...ssh, capabilities: { shell: true } } },
    },
    () => {
      const capabilities = live.connection_rules.ssh.capabilities;
      return {
        connection_rules: {
          ssh: {
            ...live.connection_rules.ssh,
            capabilities: { ...capabilities, local_port_forwarding: true },
          },
        },
      };
    },
  ],
  [
    "a longer session",
    AccessApplication,
    { ...app, SessionDuration: "24h" },
    () => ({ session_duration: "720h" }),
  ],
  [
    "a longer session than the default",
    AccessApplication,
    app,
    () => ({ session_duration: "720h" }),
  ],
  [
    "the cookie setting",
    AccessApplication,
    app,
    () => ({ same_site_cookie_attribute: "none" }),
  ],
  ["who is included", AccessPolicy, policy, () => ({ include: [email] })],
])(
  "restores %s when someone else gives more access",
  async (_, R, config, theirs) => {
    await deploy(R, config);
    const before = structuredClone(live);
    Object.assign(live, theirs());
    writes = 0;
    await deploy(R, config);
    expect(writes).toBe(1);
    expect(live.rule_settings ?? null).toEqual(before.rule_settings ?? null);
    expect(live.connection_rules ?? null).toEqual(
      before.connection_rules ?? null,
    );
    expect(live.session_duration).toBe(before.session_duration);
    expect(live.same_site_cookie_attribute).toBe(
      before.same_site_cookie_attribute,
    );
    expect(live.include).toEqual(before.include);
  },
);

const linkedTo = (id: string, decision: string) => ({
  id,
  decision,
  precedence: 2,
  reusable: true,
});

it("removes a linked policy that gives access, and not one that denies", async () => {
  await deploy(AccessApplication, app);
  live.policies = [linkedTo("evil", "bypass")];
  await deploy(AccessApplication, app);
  expect(live.policies).toEqual([]);

  live.policies = [linkedTo("no", "deny")];
  expect(await refused(deploy(AccessApplication, app))).toContain("Policies");
  expect(live.policies).toEqual([linkedTo("no", "deny")]);
  const renamed = deploy(AccessApplication, { ...app, AppName: "b" });
  expect(await refused(renamed)).toContain("Policies");
});

it.each<[string, any, any, () => object, string]>([
  [
    "a longer session of a policy",
    AccessPolicy,
    policy,
    () => ({ session_duration: "720h" }),
    "SessionDuration",
  ],
  [
    "another email claim",
    AccessIdentityProvider,
    provider,
    () => ({ config: { ...live.config, email_claim_name: "other" } }),
    "Config.email_claim_name",
  ],
  [
    "a setting of a Gateway rule that matches less",
    GatewayRule,
    { ...rule, RuleSettings: { block_reason: "ours" } },
    () => ({
      rule_settings: {
        block_reason: "ours",
        ignore_cname_category_matches: true,
      },
    }),
    "RuleSettings.ignore_cname_category_matches",
  ],
])(
  "doesn't hide %s, and refuses to remove it",
  async (_, R, config, theirs, name) => {
    await deploy(R, config);
    Object.assign(live, theirs());
    const before = structuredClone(live);
    // The plan shows it, so the deploy of unchanged code calls the update.
    expect(await refused(deploy(R, config))).toContain(name);
    expect(live).toEqual(before);
  },
);

it.each<[string, any, any, object, object, string]>([
  [
    "the expiry of a token",
    AccountToken,
    token,
    { ExpiresOn: later },
    { expires_on: "2032-01-01T00:00:00Z" },
    "ExpiresOn",
  ],
  [
    "the session of a policy",
    AccessPolicy,
    policy,
    { SessionDuration: "1h" },
    { session_duration: "24h" },
    "SessionDuration",
  ],
  [
    "the Identity of a Gateway rule",
    GatewayRule,
    rule,
    { Identity: "ours" },
    { identity: "theirs" },
    "Identity",
  ],
])(
  "doesn't drop the removal of %s that someone else changed",
  async (_, R, config, ours, theirs, name) => {
    await deploy(R, { ...config, ...ours });
    Object.assign(live, theirs);
    expect(await refused(deploy(R, config))).toContain(name);
  },
);

it("removes an exception that someone else adds to a policy that denies", async () => {
  const denies = { ...policy, Decision: "deny" };
  await deploy(AccessPolicy, denies);
  live.exclude = [email];
  await deploy(AccessPolicy, denies);
  expect(live.exclude ?? []).toEqual([]);
});

it.each<[string, any, any, () => object, string]>([
  [
    "an exception of a group",
    AccessGroup,
    group,
    () => ({ exclude: [email] }),
    "Exclude",
  ],
  [
    "another SSH user",
    AccessPolicy,
    { ...policy, ConnectionRules: { ssh: { allow_email_alias: true } } },
    () => ({
      connection_rules: {
        ssh: { allow_email_alias: true, usernames: ["root"] },
      },
    }),
    "ConnectionRules.ssh.usernames",
  ],
  [
    "another day of a schedule",
    GatewayRule,
    { ...rule, Schedule: { mon: "08:00-12:00" } },
    () => ({ schedule: { mon: "08:00-12:00", tue: "00:00-24:00" } }),
    "Schedule.tue",
  ],
  [
    "a destination",
    AccessApplication,
    {
      ...app,
      Domain: undefined,
      Destinations: [{ type: "public", uri: "a.example.com" }],
    },
    () => ({
      destinations: [
        ...live.destinations,
        { type: "public", uri: "a.example.com/admin" },
      ],
    }),
    "Destinations",
  ],
])(
  "doesn't hide %s that someone else adds",
  async (_, R, config, theirs, name) => {
    await deploy(R, config);
    Object.assign(live, theirs());
    expect(await refused(deploy(R, config))).toContain(name);
  },
);

it.each<[string, any, any, object]>([
  [
    "a session",
    AccessApplication,
    { ...app, SessionDuration: "24h" },
    { session_duration: "1h" },
  ],
  [
    "a cookie setting",
    AccessApplication,
    { ...app, EnableBindingCookie: false },
    { enable_binding_cookie: true },
  ],
  [
    "the secure web gateway",
    AccessMcpPortal,
    {
      McpPortalId: "p",
      McpPortalName: "a",
      Hostname: "mcp.example.com",
      SecureWebGateway: false,
    },
    { secure_web_gateway: true },
  ],
])(
  "applies %s that the code sets to its default",
  async (_, R, config, theirs) => {
    await deploy(R, config);
    const before = structuredClone(live);
    Object.assign(live, theirs);
    await deploy(R, config);
    expect(live).toMatchObject(before);
  },
);

it("doesn't lose a change of a param that no read returns", async () => {
  await deploy(AccessGroup, { ...group, IsDefault: true });
  live.exclude = [email];
  const changed = deploy(AccessGroup, { ...group, IsDefault: false });
  expect(await refused(changed)).toContain("Exclude");
});

it("refuses to remove a claim that differs only in its case", async () => {
  const claim = (claim_value: string) => ({
    oidc: { claim_name: "role", claim_value, identity_provider_id: "idp" },
  });
  const config = { ...policy, Exclude: [claim("admin")] };
  await deploy(AccessPolicy, config);
  live.exclude = [...live.exclude, claim("Admin")];
  const renamed = deploy(AccessPolicy, { ...config, PolicyName: "b" });
  expect(await refused(renamed)).toContain("Exclude");
});

it("removes an expiry of a Gateway rule that Cloudflare writes in another form", async () => {
  const Expiration = { expires_at: "2031-01-01T00:00:00Z" };
  await deploy(GatewayRule, { ...rule, Expiration });
  live.expiration = { expires_at: "2031-01-01T00:00:00.000Z", expired: false };
  await deploy(GatewayRule, rule);
  expect(live.expiration).toBeUndefined();
});

it("updates and removes a rule of a group that Cloudflare stores in another form", async () => {
  const stores = () => {
    live.exclude = [{ ip: { ip: "192.0.2.1/32" } }];
  };
  const Exclude = [{ ip: { ip: "192.0.2.1" } }];
  await deploy(AccessGroup, { ...group, Exclude });
  stores();
  await deploy(AccessGroup, { ...group, GroupName: "b", Exclude });
  expect(live.name).toBe("b");
  stores();
  await deploy(AccessGroup, { ...group, GroupName: "b" });
  expect(live.exclude ?? []).toEqual([]);
});

it("applies a new name that differs only in its case, or refuses", async () => {
  await deploy(AccessPolicy, { ...policy, PolicyName: "staff" });
  live.exclude = [email];
  const renamed = { ...policy, PolicyName: "Staff" };
  expect(await refused(deploy(AccessPolicy, renamed))).toContain("Exclude");
});
