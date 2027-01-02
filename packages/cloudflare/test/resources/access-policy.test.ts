import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import {
  AccessPolicy,
  type AccessPolicyUpdateParams,
  type AccessRule,
} from "src/resources/access";
import { KVNamespace } from "src/resources/kv";
import { calls, fail, mockFetch, ok } from "../mock-api";

const POLICIES_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/access/policies";
const POLICY_URL = `${POLICIES_URL}/p1`;

const key = { AccountId: "acc", PolicyId: "p1" };
const everyone: AccessRule[] = [{ everyone: {} }];
const config: AccessPolicyUpdateParams = {
  PolicyName: "Staff",
  Decision: "allow",
  Include: everyone,
};

const policyWith = (overrides: object = {}) =>
  new AccessPolicy("policy:staff", { config: { ...config, ...overrides } });
const policy = policyWith();
const paramsOf = (overrides: object = {}) => policyWith(overrides).getParams();

const stored = {
  id: "p1",
  uid: "p1",
  name: "Staff",
  decision: "allow",
  include: everyone,
  exclude: [],
  require: [],
  reusable: true,
  app_count: 0,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

const missing = () => fail(404, 12135, "access.api.error.not_found");
const bodyOf = (index: number) => JSON.parse(calls[index]!.body as string);

/** The message with which the schema refuses `value`, if it does. */
async function issueOf(param: keyof typeof policy.schema, value: unknown) {
  const result = await (policy.schema[param].value as any)[
    "~standard"
  ].validate(value);
  return result.issues?.[0].message as string | undefined;
}

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("create", () => {
  it("sends the params and returns the ID", async () => {
    mockFetch(() => ok(stored));

    const output = await policy.create(
      await paramsOf({
        SessionDuration: "1h",
        ConnectionRules: { ssh: { usernames: ["root"] } },
      }),
    );

    expect(output).toEqual({ PolicyId: "p1" });
    expect(calls.map(({ method, url }) => [method, url])).toEqual([
      ["POST", POLICIES_URL],
    ]);
    expect(bodyOf(0)).toEqual({
      name: "Staff",
      decision: "allow",
      include: everyone,
      session_duration: "1h",
      connection_rules: {
        ssh: { usernames: ["root"], allow_email_alias: false },
      },
    });
  });

  it("leaves out empty connection rules, which Cloudflare would store", async () => {
    mockFetch(() => ok(stored));

    await policy.create(await paramsOf({ ConnectionRules: {} }));

    expect(bodyOf(0)).not.toHaveProperty("connection_rules");
  });

  it("says which rule Cloudflare refused", async () => {
    mockFetch(() =>
      Response.json(
        {
          success: false,
          errors: [
            {
              code: 12130,
              message:
                "access.api.error.invalid_request: invalid 'include' configuration",
              error_chain: [
                { message: "invalid geo rule" },
                { message: "invalid country code" },
              ],
            },
          ],
          result: null,
        },
        { status: 400 },
      ),
    );

    await expect(policy.create(await paramsOf())).rejects.toThrow(
      "invalid 'include' configuration (invalid geo rule: invalid country code)",
    );
  });

  it("doesn't know the outcome when no answer arrives", async () => {
    mockFetch(() => {
      throw new TypeError("lost response");
    });

    await expect(policy.create(await paramsOf())).rejects.toThrow(
      ResourceCreationUnknownError,
    );
  });

  it("has no find, so deploy never takes over a policy with the same name", () => {
    expect(policy.find).toBeUndefined();
  });
});

describe("read", () => {
  it("returns the default of each field that Cloudflare leaves out", async () => {
    mockFetch(() => ok(stored));

    expect(await policy.read!(key)).toEqual({
      ...key,
      ...config,
      Exclude: [],
      Require: [],
      SessionDuration: "",
      PurposeJustificationRequired: false,
      PurposeJustificationPrompt: "",
      ApprovalRequired: false,
      ApprovalGroups: [],
      ConnectionRules: {},
    });
    expect(calls[0]!.url).toBe(POLICY_URL);
  });

  it("drops what Cloudflare adds to a rule", async () => {
    const identity_provider_id = "idp";
    mockFetch(() =>
      ok({
        ...stored,
        include: [
          { azureAD: { id: "x", identity_provider_id, name: "" } },
          { "github-organization": { id: "", name: "x" } },
          { new_kind: { a: "b" } },
        ],
        connection_rules: { ssh: { usernames: null, allow_email_alias: true } },
      }),
    );

    expect(await policy.read!(key)).toMatchObject({
      Include: [
        { azureAD: { id: "x", identity_provider_id } },
        { "github-organization": { name: "x" } },
        { new_kind: { a: "b" } },
      ],
      ConnectionRules: { ssh: { allow_email_alias: true } },
    });
  });

  it("reports a policy that doesn't exist", async () => {
    mockFetch(missing);

    await expect(policy.read!(key)).rejects.toThrow(ResourceNotFoundError);
  });
});

describe("update", () => {
  it("replaces the policy, and keeps the members that notation doesn't manage", async () => {
    const unmanaged = {
      isolation_required: true,
      mfa_config: { allowed_authenticators: ["totp"] },
      policy_resolution_account_id: "other",
    };
    mockFetch(() => ok({ ...stored, session_duration: "1h", ...unmanaged }));

    const params = await paramsOf({ Decision: "deny" });
    const patch = { Decision: "deny", SessionDuration: undefined };
    await policy.update!(key, patch as never, params, {
      SessionDuration: "1h",
    } as never);

    expect(calls.map(({ method, url }) => [method, url])).toEqual([
      ["GET", POLICY_URL],
      ["PUT", POLICY_URL],
    ]);
    expect(bodyOf(1)).toEqual({
      name: "Staff",
      decision: "deny",
      include: everyone,
      ...unmanaged,
    });
  });
});

describe("delete", () => {
  it("accepts that the policy is already gone", async () => {
    mockFetch(missing);

    await policy.delete(key, {} as never);

    expect(calls[0]).toMatchObject({ method: "DELETE", url: POLICY_URL });
  });

  it("says what to do when an application uses the policy", async () => {
    mockFetch(() =>
      fail(
        409,
        12132,
        "access.api.error.conflict: policy is being used by at least one app",
      ),
    );

    await expect(policy.delete(key, {} as never)).rejects.toThrow(
      "Remove the policy from its applications, then try again.",
    );
  });

  it("tries again after a rate limit", async () => {
    mockFetch(() => fail(400, 971, "Please wait, rate limited"));

    await expect(policy.delete(key, {} as never)).rejects.toThrow(
      ResourceOperationPendingError,
    );
  });
});

describe("the params", () => {
  it("are in the form that Cloudflare returns", async () => {
    const params = await paramsOf({
      Include: [
        { ip: { ip: "192.0.2.1" } },
        { email_domain: { domain: "Example.COM" } },
        { email: { email: "Someone@Example.com" } },
      ],
      Exclude: [{ geo: { country_code: "gb" } }],
      ConnectionRules: {
        ssh: { usernames: ["root"], capabilities: { sftp: true } },
        rdp: {},
      },
    });

    expect(params).toMatchObject({
      AccountId: "acc",
      Include: [
        { ip: { ip: "192.0.2.1/32" } },
        { email_domain: { domain: "example.com" } },
        { email: { email: "Someone@Example.com" } },
      ],
      Exclude: [{ geo: { country_code: "GB" } }],
      ConnectionRules: {
        ssh: {
          usernames: ["root"],
          allow_email_alias: false,
          capabilities: {
            shell: false,
            exec: false,
            sftp: true,
            local_port_forwarding: false,
          },
        },
        rdp: {},
      },
    });
    expect(params).not.toHaveProperty("Require");
  });

  const email = { email: { email: "a@example.com" } };
  const context = {
    auth_context: { id: "x", ac_id: "c1", identity_provider_id: "idp" },
  };

  it.each<[string, object]>([
    [
      "The Access policy Staff has the decision bypass, which can't have the rule email in Include",
      { Decision: "bypass", Include: [email] },
    ],
    [
      "has the decision non_identity, which can't have the rule email in Exclude",
      { Decision: "non_identity", Exclude: [email] },
    ],
    [
      "has the decision bypass, which can't have the rule certificate in Require",
      { Decision: "bypass", Require: [{ certificate: {} }] },
    ],
    [
      "has the decision allow, which can't have the rule service_token_tag in Include",
      { Include: [{ service_token_tag: { key: "a", value: "b" } }] },
    ],
    ["Only Require can have it", { Exclude: [context] }],
    [
      "Only an allow policy can have PurposeJustificationRequired",
      { Decision: "deny", PurposeJustificationRequired: true },
    ],
    [
      "also needs PurposeJustificationRequired: true",
      { ApprovalRequired: true },
    ],
    [
      "also need ApprovalRequired: true",
      {
        ApprovalGroups: [
          { approvals_needed: 1, email_addresses: ["a@example.com"] },
        ],
      },
    ],
  ])("are refused together: %s", async (message, overrides) => {
    await expect(paramsOf(overrides)).rejects.toThrow(message);
  });

  it("accept each kind of rule where Cloudflare accepts it", async () => {
    await paramsOf({ Require: [context] });
    await paramsOf({
      Decision: "non_identity",
      Include: [
        { any_valid_service_token: {} },
        { service_token_tag: { key: "a", value: "b" } },
      ],
    });
    await paramsOf({
      Decision: "bypass",
      Include: [{ group: { id: "g" } }, { service_token: { token_id: "t" } }],
    });
  });
});

describe("a plan with an output that isn't known yet", () => {
  const namespace = new KVNamespace("kv", { config: { Title: "kv" } });
  // Stands for the ID of any resource that deploy creates.
  const id = namespace.outputRef("NamespaceId");

  it("keeps the other params known", async () => {
    const params = await policyWith({
      Include: [{ login_method: { id } }],
      Exclude: [{ geo: { country_code: "gb" } }],
    }).planParams();

    expect(params).toMatchObject({
      AccountId: "acc",
      Decision: "allow",
      Exclude: [{ geo: { country_code: "GB" } }],
    });
  });

  it("still fails for a rule that the policy can't have", async () => {
    await expect(
      policyWith({
        Decision: "bypass",
        Include: [{ group: { id } }, { email: { email: "a@example.com" } }],
      }).planParams(),
    ).rejects.toThrow("can't have the rule email in Include");
  });
});

describe("the schema", () => {
  it("counts the bytes of the name and the prompt, as Cloudflare does", async () => {
    expect(await issueOf("PolicyName", "é".repeat(75))).toBeUndefined();
    expect(await issueOf("PolicyName", "é".repeat(76))).toContain("150 bytes");
    expect(await issueOf("PolicyName", " ")).toContain("can't be empty");
    expect(
      await issueOf("PurposeJustificationPrompt", "x".repeat(500)),
    ).toBeUndefined();
    expect(
      await issueOf("PurposeJustificationPrompt", "é".repeat(251)),
    ).toContain("500 bytes");
  });

  it.each(["", "30m", "2h45m", "1.5h", "0s"])(
    "accepts the session duration %j",
    async (duration) => {
      expect(await issueOf("SessionDuration", duration)).toBeUndefined();
    },
  );

  it.each(["1d", "soon", "-1h", "30", " 1h"])(
    "refuses the session duration %j",
    async (duration) => {
      expect(await issueOf("SessionDuration", duration)).toBeDefined();
    },
  );

  it.each<[string, unknown]>([
    ["has no members", {}],
    ["has everyone and email", { everyone: {}, email: { email: "a@b.c" } }],
    ["emial isn't a kind of Access rule", { emial: { email: "a@b.c" } }],
    [
      "The Access rule email is invalid at email. It must be an email address.",
      { email: { email: "example.com" } },
    ],
    ["without an @ or a *", { email_domain: { domain: "@example.com" } }],
    ["without an @ or a *", { email_domain: { domain: "*.example.com" } }],
    ["must be a domain", { email_domain: { domain: "example.com\u0085" } }],
    ["must be an email", { email: { email: "a@example.com\u0085" } }],
    ["not as ::ffff:192.0.2.1", { ip: { ip: "::ffff:192.0.2.1" } }],
    ["two letters", { geo: { country_code: "GBR" } }],
    [
      "same score twice",
      { user_risk_score: { user_risk_score: ["low", "low"] } },
    ],
    ["The Access rule okta is invalid", { okta: { name: "x" } }],
    ["start or end with a space", { auth_method: { auth_method: "mfa\n" } }],
    ["start or end with a space", { login_method: { id: " x" } }],
    ["start or end with a space", { login_method: { id: "\u0085x" } }],
    [
      "The Access rule device_posture is invalid",
      { device_posture: { integration_uid: "x", account_id: undefined } },
    ],
  ])("refuses a rule: %s", async (message, rule) => {
    for (const param of ["Include", "Exclude", "Require"] as const) {
      expect(await issueOf(param, [rule])).toContain(message);
    }
  });

  it("needs a rule in Include, and not in Exclude and Require", async () => {
    expect(await issueOf("Include", [])).toContain("at least one rule");
    expect(await issueOf("Exclude", [])).toBeUndefined();
    expect(await issueOf("Require", [])).toBeUndefined();
  });

  it.each([
    { approvals_needed: 1 },
    { approvals_needed: 1, email_addresses: [] },
    { approvals_needed: 2, email_addresses: ["a@example.com"] },
    { approvals_needed: 0, email_addresses: ["a@example.com"] },
    { approvals_needed: 1, email_list_uuid: "x" },
    {
      approvals_needed: 1,
      email_addresses: [],
      email_list_uuid: "00000000-0000-4000-8000-000000000000",
    },
    {
      approvals_needed: 1,
      email_addresses: ["a@example.com"],
      email_list_uuid: "00000000-0000-4000-8000-000000000000",
    },
  ])("refuses the approval group %j", async (group) => {
    expect(await issueOf("ApprovalGroups", [group])).toBeDefined();
  });

  it.each([
    { ssh: {} },
    { ssh: { usernames: [] } },
    { ssh: { usernames: ["root"], capabilities: { shell: false } } },
    { rdp: { allowed_clipboard_local_to_remote_formats: [] } },
    { rdp: { allowed_clipboard_local_to_remote_formats: ["image"] } },
  ])("refuses the connection rules %j", async (rules) => {
    expect(await issueOf("ConnectionRules", rules)).toBeDefined();
  });
});
