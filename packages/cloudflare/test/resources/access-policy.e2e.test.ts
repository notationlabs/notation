import { expect, it } from "vitest";
import type { AccessPolicyUpdateParams } from "src/resources/access";
import { accountId, api, describeE2e, runPrefix, useProject } from "../e2e";
import { accessIpRanges } from "../fixtures/access-ip-ranges";

type CloudflarePolicy = {
  id: string;
  name: string;
  updated_at: string;
  [member: string]: unknown;
};

/** The reusable policies whose name starts with `runPrefix`, by their label. */
async function policiesOfRun(): Promise<Record<string, CloudflarePolicy>> {
  const response = await api<CloudflarePolicy[]>(
    "GET",
    "/access/policies?per_page=1000",
  );
  if (!response.success) {
    throw new Error(
      `Listing the policies failed: ${JSON.stringify(response.errors)}`,
    );
  }
  return Object.fromEntries(
    response.result
      .filter((policy) => policy.name?.startsWith(runPrefix))
      .map((policy) => [policy.name.slice(runPrefix.length + 1), policy]),
  );
}

// No application uses these policies, so they let nobody in or out.
describeE2e("AccessPolicy", () => {
  const project = useProject();
  const nobody = "00000000-0000-4000-8000-000000000000";
  const identity_provider_id = nobody;

  // Some values are written differently from how Cloudflare returns them. The
  // second deploy shows that deploy doesn't treat this as a change.
  const config: Record<string, Omit<AccessPolicyUpdateParams, "PolicyName">> = {
    staff: {
      Decision: "allow",
      Include: [
        { email_domain: { domain: "Example.COM" } },
        { email: { email: "Someone@Example.com" } },
      ],
      Exclude: [{ geo: { country_code: "fr" } }],
      Require: [{ ip: { ip: "198.51.100.7/24" } }],
      SessionDuration: "1h30m",
      PurposeJustificationRequired: true,
      PurposeJustificationPrompt: " Why?\nBe brief. ",
      ApprovalRequired: true,
      ApprovalGroups: [
        { approvals_needed: 1, email_addresses: ["Lead@example.com"] },
        {
          approvals_needed: 2,
          email_list_uuid: "ABCDEF00-0000-4000-8000-00000000ABCD",
        },
      ],
      ConnectionRules: {
        ssh: { usernames: ["root"], capabilities: { shell: true } },
        rdp: { allowed_clipboard_local_to_remote_formats: ["file", "text"] },
      },
    },
    kinds: {
      Decision: "allow",
      Include: [
        { everyone: {} },
        { ip: { ip: "192.0.2.1" } },
        { ip: { ip: "2001:DB8:0:0:0:0:0:1" } },
        { ip: { ip: "2001:db8:ffff::1/33" } },
        { ip: { ip: "::/0" } },
        { certificate: {} },
        { common_name: { common_name: "Device.example" } },
        { email_list: { id: nobody } },
        { ip_list: { id: nobody } },
        { device_posture: { integration_uid: nobody } },
        { device_posture: { integration_uid: nobody, account_id: accountId } },
        { login_method: { id: nobody } },
        { auth_method: { auth_method: "mfa" } },
        { azureAD: { id: "x", identity_provider_id } },
        { okta: { name: "x", identity_provider_id } },
        { "github-organization": { name: "x" } },
        { "github-organization": { name: "x", team: "y" } },
        { saml: { attribute_name: "a", attribute_value: "" } },
        {
          oidc: { claim_name: "a", claim_value: "b", identity_provider_id },
        },
        {
          external_evaluation: {
            evaluate_url: "https://example.com/evaluate",
            keys_url: "https://example.com/keys",
          },
        },
        { user_risk_score: { user_risk_score: ["high", "low"] } },
        { cloudflare_account_member: {} },
        { cloudflare_account_member: { account_id: accountId } },
      ],
      Require: [
        { auth_context: { id: "x", ac_id: "c1", identity_provider_id } },
      ],
      ConnectionRules: { ssh: { allow_email_alias: true }, rdp: {} },
    },
    // An account with strict service token authentication refuses a service
    // token rule in an allow policy.
    services: {
      Decision: "non_identity",
      Include: [
        { any_valid_service_token: {} },
        { service_token_tag: { key: "team", value: "web" } },
      ],
    },
    open: { Decision: "bypass", Include: [{ everyone: {} }] },
  };

  function writeProject() {
    const declarations = Object.entries(config).map(
      ([label, policy]) =>
        `new access.AccessPolicy(${JSON.stringify(`policy:${label}`)}, { config: ${JSON.stringify({ PolicyName: `${runPrefix}-${label}`, ...policy })} });`,
    );
    project.write(
      "infra/main.ts",
      `
      import { access } from "@notation/cloudflare/resources";

      ${declarations.join("\n      ")}
      `,
    );
  }

  it("creates policies with each decision and kind of rule", async () => {
    // Runs after the destroy, as `useProject` doesn't check policies.
    project.onCleanup(async () => {
      const left = Object.values(await policiesOfRun());
      if (left.length > 0) {
        throw new Error(
          `The run left these Access policies: ${left.map(({ name, id }) => `${name} (${id})`).join(", ")}`,
        );
      }
    });
    writeProject();

    await project.notation("deploy");

    const policies = await policiesOfRun();
    expect(Object.keys(policies).sort()).toEqual(Object.keys(config).sort());
    expect(policies.staff).toMatchObject({
      decision: "allow",
      reusable: true,
      include: [
        { email_domain: { domain: "example.com" } },
        { email: { email: "Someone@Example.com" } },
      ],
      exclude: [{ geo: { country_code: "FR" } }],
      require: [{ ip: { ip: "198.51.100.0/24" } }],
      session_duration: "1h30m",
      purpose_justification_required: true,
      purpose_justification_prompt: " Why?\nBe brief. ",
      approval_required: true,
      connection_rules: {
        ssh: {
          usernames: ["root"],
          allow_email_alias: false,
          capabilities: { shell: true, exec: false },
        },
      },
    });
  });

  it("changes nothing on the next deploy", async () => {
    const before = await policiesOfRun();

    const plan = await project.plan();
    await project.notation("deploy");

    expect(
      plan.nodes.filter(
        (node: { decision: string }) => node.decision !== "noop",
      ),
    ).toEqual([]);
    expect(await policiesOfRun()).toEqual(before);
  });

  it("updates a policy in place, and clears the params that code no longer sets", async () => {
    const before = (await policiesOfRun()).staff!;
    config.staff = { Decision: "deny", Include: [{ everyone: {} }] };
    writeProject();

    await project.notation("deploy");

    const after = (await policiesOfRun()).staff!;
    expect(after).toEqual({
      id: before.id,
      uid: before.id,
      name: before.name,
      decision: "deny",
      include: [{ everyone: {} }],
      exclude: [],
      require: [],
      reusable: true,
      app_count: 0,
      created_at: before.created_at,
      updated_at: expect.any(String),
    });
  });

  it("sets a policy back that was changed outside notation, and creates a deleted one again", async () => {
    const before = await policiesOfRun();
    const changed = await api("PUT", `/access/policies/${before.staff!.id}`, {
      name: before.staff!.name,
      decision: "deny",
      include: [{ everyone: {} }],
      exclude: [{ ip: { ip: "192.0.2.0/24" } }],
      session_duration: "24h",
      connection_rules: { ssh: { usernames: ["root"] } },
    });
    expect(changed.errors).toEqual([]);
    const deleted = await api("DELETE", `/access/policies/${before.open!.id}`);
    expect(deleted.errors).toEqual([]);

    await project.notation("deploy");

    const after = await policiesOfRun();
    expect(after.staff).toEqual({
      ...before.staff,
      updated_at: expect.any(String),
    });
    expect(after.open).toMatchObject({ decision: "bypass" });
    expect(after.open!.id).not.toBe(before.open!.id);
  });

  it("fails for a rule that Cloudflare refuses, and says why", async () => {
    const before = await policiesOfRun();
    const { open } = config;
    config.open = {
      Decision: "bypass",
      Include: [{ geo: { country_code: "ZZ" } }],
    };
    writeProject();

    await expect(project.notation("deploy")).rejects.toThrow(
      "invalid geo rule: invalid country code",
    );
    expect((await policiesOfRun()).open).toEqual(before.open);
    config.open = open!;
    writeProject();
  });

  // The schema and `deriveParams` refuse these values. The test sends them to
  // Cloudflare, to show why.
  it("refuses only what Cloudflare refuses or misreads", async () => {
    const send = async (input: object) => {
      const response = await api<CloudflarePolicy>("POST", "/access/policies", {
        name: `${runPrefix}-raw`,
        decision: "allow",
        include: [{ everyone: {} }],
        ...input,
      });
      if (!response.success) return response.errors[0]!.message;
      const { id } = response.result;
      const read = await api("GET", `/access/policies/${id}`);
      const deleted = await api("DELETE", `/access/policies/${id}`);
      expect(deleted.errors).toEqual([]);
      return read.result;
    };
    const email = { email: { email: "a@example.com" } };

    const longest = runPrefix + "é".repeat((150 - runPrefix.length) >> 1);
    expect(await send({ name: longest })).toMatchObject({ name: longest });
    expect(await send({ name: `${longest}é` })).toContain(
      "policy name must be less than 151 characters",
    );
    const purpose_justification_prompt = "é".repeat(250);
    expect(await send({ purpose_justification_prompt })).toMatchObject({
      purpose_justification_prompt,
    });
    expect(
      await send({ purpose_justification_prompt: "é".repeat(251) }),
    ).toContain("must be less than 500 characters");

    expect(
      await send({
        include: [
          { ip: { ip: "::ffff:192.0.2.1" } },
          { login_method: { id: " x " } },
        ],
      }),
    ).toMatchObject({
      include: [{ ip: { ip: "::/32" } }, { login_method: { id: "x" } }],
    });

    // Cloudflare removes U+0085 and keeps U+FEFF. `trim` does the opposite.
    const loginMethods = ["\t\n\v\f\r x \u00a0\u2028\u3000", "\u0085x\u0085"];
    expect(
      await send({
        include: [...loginMethods, "\ufeffx\ufeff"].map((id) => ({
          login_method: { id },
        })),
      }),
    ).toMatchObject({
      include: ["x", "x", "\ufeffx\ufeff"].map((id) => ({
        login_method: { id },
      })),
    });

    expect(
      await send({
        include: [
          { email: { email: "\u0085a@example.com\u0085" } },
          { email: { email: " a@example.com " } },
          { email_domain: { domain: "\u0085example.com\u0085" } },
          { email_domain: { domain: " example.com " } },
        ],
      }),
    ).toMatchObject({
      include: [
        email,
        email,
        { email_domain: { domain: "example.com" } },
        { email_domain: { domain: "example.com" } },
      ],
    });

    expect(
      await send({ include: accessIpRanges.map(([ip]) => ({ ip: { ip } })) }),
    ).toMatchObject({
      include: accessIpRanges.map(([, ip]) => ({ ip: { ip } })),
    });

    const misread = [
      { email_domain: { domain: "@example.com" } },
      { email_domain: { domain: "*.example.com" } },
      { email: { email: "not an address" } },
    ];
    expect(await send({ include: misread })).toMatchObject({
      include: misread,
    });

    const approval_groups = [
      { approvals_needed: 1, email_addresses: ["a@example.com"] },
    ];
    const withoutApproval = await send({ approval_groups });
    expect(withoutApproval).toMatchObject({ approval_groups });
    expect(withoutApproval).not.toHaveProperty("approval_required");
    const approval = {
      purpose_justification_required: true,
      approval_required: true,
    };
    const list = {
      approvals_needed: 1,
      email_list_uuid: "ABCDEF00-0000-4000-8000-00000000ABCD",
    };
    expect(
      await send({
        ...approval,
        approval_groups: [{ ...list, email_addresses: [] }],
      }),
    ).toHaveProperty("approval_groups", [list]);
    expect(
      await send({
        ...approval,
        approval_groups: [{ approvals_needed: 1, email_addresses: [] }],
      }),
    ).toContain("exactly one of email_list_uuid, email_addresses");

    await Promise.all(
      ["deny", "non_identity", "bypass"].map(async (decision) => {
        expect(
          await send({ decision, purpose_justification_required: true }),
        ).toContain("can only be enabled for 'Allow' policies");
      }),
    );
    const certificate = { certificate: {} };
    const tag = { service_token_tag: { key: "a", value: "b" } };
    for (const member of ["include", "exclude", "require"]) {
      const refused = [
        { decision: "non_identity", [member]: [email] },
        { decision: "bypass", [member]: [email] },
        { decision: "bypass", [member]: [certificate] },
        { decision: "allow", [member]: [tag] },
      ];
      await Promise.all(
        refused.map(async (input) => {
          expect(await send(input), JSON.stringify(input)).toContain(
            `invalid '${member}' configuration`,
          );
        }),
      );
    }
  });

  it("creates another policy when one with the name exists, and leaves that one on destroy", async () => {
    const theirs = await api<CloudflarePolicy>("POST", "/access/policies", {
      name: `${runPrefix}-taken`,
      decision: "deny",
      include: [{ everyone: {} }],
    });
    expect(theirs.errors).toEqual([]);
    project.onCleanup(async () => {
      await api("DELETE", `/access/policies/${theirs.result.id}`);
    });
    config.taken = { Decision: "allow", Include: [{ everyone: {} }] };
    writeProject();
    await project.notation("deploy");

    await project.notation("destroy");

    expect(await policiesOfRun()).toEqual({ taken: theirs.result });
  });
});
