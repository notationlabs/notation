# Access

Cloudflare Access protects applications with login rules. Use `notation.cloudflare.access_policy` to manage reusable Access policies that one or more applications can share. Notation Deploy manages the policy itself and leaves Access applications and policy attachments to you.

Grant `CLOUDFLARE_API_TOKEN` the **Access: Policies Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Declare a policy

This policy allows visitors with an `example.com` email address, blocks one contractor, and keeps each session valid for 12 hours:

```blood [infra/access.blood]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let staff = notation.cloudflare.access_policy(
        id: "policy:staff",
        name: "orders--dev--staff",
        decision: .Allow,
        include: [.EmailDomain("example.com")],
        exclude: [.Email("contractor@example.com")],
        session_duration: .Some("12h"),
    )
}
```

`notation.cloudflare.access_policy` returns a `notation.Output` for `PolicyId`. Keep `id` stable across deployments. `name` is the dashboard label, up to 150 UTF-8 bytes, and Cloudflare allows duplicate names.

A policy has no effect until you attach it to an application in the Cloudflare dashboard or through the [Cloudflare Access API](https://developers.cloudflare.com/api/resources/zero_trust/subresources/access/subresources/applications/).

A visitor matches a policy when they match at least one rule in `include`, every rule in `require`, and no rule in `exclude`.

| Decision | Effect |
| :--- | :--- |
| `.Allow` | Grants access after login |
| `.Deny` | Blocks the request |
| `.NonIdentity` | Grants access using a non-login credential such as a service token |
| `.Bypass` | Skips Access checks for the request |

In the Cloudflare dashboard, `.Deny` appears as **Block** and `.NonIdentity` appears as **Service Auth**.

## Filter visitors with rules

Pass variants of `notation.cloudflare.AccessRule` in `include`, `exclude`, and `require`. Use `.Some(value)` or `.None` for optional fields such as `team`, `account_id`, and optional `identity_provider_id` values.

```blood [infra/access.blood]
let ci = notation.cloudflare.access_policy(
    id: "policy:ci",
    name: "orders--prod--ci",
    decision: .NonIdentity,
    include: [.ServiceTokenTag { key: "role", value: "deploy" }],
    require: [.Ip("198.51.100.0/24")],
)
```

Keep these constraints in mind when combining decisions and rules:

- `.AuthContext` works only in `require`.
- `.ServiceTokenTag` works only with `.NonIdentity`.
- `.NonIdentity` and `.Bypass` cannot use login rules such as `.Email`, `.EmailDomain`, `.Okta`, `.Saml`, `.Oidc`, or `.UserRiskScore`.
- `.Bypass` also rejects `.AnyValidServiceToken` and `.Certificate`.
- `plan` does not validate `.Gsuite` or `.LinkedAppToken` against the decision, so Cloudflare rejects invalid combinations during `deploy`.

Write IPv4 addresses in dotted decimal form, such as `192.0.2.1` or `192.0.2.0/24`. Deploy rejects IPv4-mapped IPv6 addresses such as `::ffff:192.0.2.1` because Cloudflare expands them to a wider range. Deploy masks host bits before comparison, so `192.0.2.9/31` becomes `192.0.2.8/31` and a bare host `192.0.2.1` becomes `192.0.2.1/32`.

Cloudflare accepts nonexistent IDs for Gateway lists, device posture checks, and identity providers, so verify each ID before deploying. Cloudflare also refuses to delete an Access group or service token while any policy references it.

## Require a reason or approval

An `.Allow` policy can prompt visitors for a reason and require approval before opening a session:

```blood [infra/access.blood]
let production = notation.cloudflare.access_policy(
    id: "policy:production",
    name: "orders--prod--operations",
    decision: .Allow,
    include: [.EmailDomain("example.com")],
    purpose_justification_required: true,
    purpose_justification_prompt: .Some("Which incident are you investigating?"),
    approval_required: true,
    approval_groups: [
        .{
            approvals_needed: 1,
            approvers: .Emails(["lead@example.com"]),
        },
    ],
)
```

Only `.Allow` policies can set `purpose_justification_required: true`. Setting `approval_required: true` requires `purpose_justification_required: true`, and supplying `approval_groups` requires `approval_required: true`. Each group accepts `.Emails(list)` with at least `approvals_needed` valid addresses, or `.EmailList(uuid)` naming a Gateway email list.

## Restrict SSH and RDP sessions

For Cloudflare infrastructure applications, pass `ssh` and `rdp` rules on `notation.cloudflare.access_policy`:

```blood [infra/access.blood]
let bastion = notation.cloudflare.access_policy(
    id: "policy:bastion",
    name: "orders--prod--bastion",
    decision: .Allow,
    include: [.EmailDomain("example.com")],
    ssh: .Some(.{
        usernames: ["deploy"],
        capabilities: .Some(.{ shell: true, exec: true }),
    }),
    rdp: .Some(.{
        allowed_clipboard_local_to_remote_formats: [.Text],
        allowed_clipboard_remote_to_local_formats: [.Text, .File],
    }),
)
```

For `ssh`, supply at least one non-empty Unix username or set `allow_email_alias: true` to permit the part of the visitor's email before `@`. Omitting `capabilities` permits shell, exec, and SFTP. When you supply `capabilities`, set at least one flag to `true`; omitted flags default to `false`.

## Change or delete a policy

Deploy updates policies in place, and changes propagate to every application using the policy within seconds.

- `notation plan --live` detects edits or deletions made outside Deploy and restores declared fields on the next deploy, clearing omitted fields such as `session_duration` or `purpose_justification_prompt`.
- Browser isolation, independent MFA, and the policy resolution account are not modeled by `notation.cloudflare.access_policy`; Deploy preserves those settings on update and ignores external changes to them.
- Moving a policy to a different `CLOUDFLARE_ACCOUNT_ID` is blocked. Restore the account ID or deploy to another stage.
- Cloudflare refuses to delete a policy that is still attached to an application. Detach the policy from every application before removing the declaration or running [`notation destroy --live`](../../cli/destroy.md).

Because Cloudflare permits duplicate policy names, Deploy never recovers a lost policy ID by name. If a previous deploy stopped after creating a policy but before saving its ID, the next deploy warns and creates another policy. Check policy IDs in the Cloudflare dashboard before removing the unused duplicate.

## Reference

### Policy options

`notation.cloudflare.access_policy(options)` accepts `notation.cloudflare.AccessPolicyOptions`, requires `notation.cloudflare.Infra`, and returns a `notation.Output` for `PolicyId`:

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID identifying the declaration in state |
| `name` | Required dashboard label up to 150 UTF-8 bytes |
| `decision` | Required `notation.cloudflare.AccessDecision` variant |
| `include` | Required non-empty `Vec<AccessRule>` where any match applies |
| `exclude` | Optional `Vec<AccessRule>` blocking matching visitors |
| `require` | Optional `Vec<AccessRule>` where all rules must match |
| `session_duration` | Optional session lifetime string such as `"2h45m"` |
| `purpose_justification_required` | Optional `bool` requiring a written access reason |
| `purpose_justification_prompt` | Optional prompt string up to 500 UTF-8 bytes |
| `approval_required` | Optional `bool` requiring per-session approval |
| `approval_groups` | Optional `Vec<ApprovalGroup>` listing approvers |
| `ssh` | Optional `Option<SshRules>` for SSH infrastructure targets |
| `rdp` | Optional `Option<RdpRules>` for RDP infrastructure targets |

`exclude`, `require`, and `approval_groups` default to `[]`. `purpose_justification_required` and `approval_required` default to `false`. `session_duration`, `purpose_justification_prompt`, `ssh`, and `rdp` default to `.None`.

`session_duration` accepts concatenated segments using `h`, `m`, `s`, `ms`, `us`, or `ns`, such as `"30m"` or `"2h45m"`, and overrides the application's session duration.

### Rule variants

`notation.cloudflare.AccessRule` exposes these variants:

| Variant | Matches |
| :--- | :--- |
| `.Everyone` | Every visitor |
| `.Email(address)` | Single email address |
| `.EmailDomain(domain)` | Email domain without `@` or `*` |
| `.EmailList(id)` | Gateway email list |
| `.Group(id)` | Access group |
| `.Ip(cidr)` | Single IP address or CIDR network |
| `.IpList(id)` | Gateway IP list |
| `.Geo(code)` | Two-character country code such as `"GB"` |
| `.AnyValidServiceToken` | Any valid service token in the account |
| `.ServiceToken(id)` | Specific service token |
| `.ServiceTokenTag { key, value }` | Service token carrying a matching tag |
| `.LinkedAppToken(id)` | OAuth token issued by another Access application |
| `.Certificate` | Any valid client certificate |
| `.CommonName(name)` | Client certificate common name |
| `.DevicePosture { integration_uid, account_id }` | Passing device posture check |
| `.LoginMethod(id)` | Identity provider |
| `.AuthMethod(method)` | Authentication method reported by the identity provider |
| `.AuthContext { id, ac_id, identity_provider_id }` | Microsoft Entra ID authentication context |
| `.AzureAd { id, identity_provider_id }` | Microsoft Entra ID group |
| `.GithubOrganization { name, team, identity_provider_id }` | GitHub organization or team |
| `.Gsuite { email, identity_provider_id }` | Google Workspace group |
| `.Okta { name, identity_provider_id }` | Okta group |
| `.Saml { attribute_name, attribute_value, identity_provider_id }` | SAML attribute |
| `.Oidc { claim_name, claim_value, identity_provider_id }` | OIDC claim |
| `.ExternalEvaluation { evaluate_url, keys_url }` | Decision from an external evaluation API |
| `.UserRiskScore(scores)` | Non-empty distinct list of `RiskScore` values |
| `.CloudflareAccountMember(account_id)` | Member of a Cloudflare account |

`RiskScore` values are `.Low`, `.Medium`, `.High`, and `.Unscored`.

- `account_id`, `team`, and optional `identity_provider_id` fields take `Option<str>`.
- `claim_value` in `.Oidc` and `attribute_value` in `.Saml` allow empty strings; all other string fields must be non-empty.
- Deploy rejects leading or trailing whitespace on list IDs, device posture IDs, identity provider fields, authentication contexts, external evaluation URLs, and account member IDs.

### Approval and connection types

These structs and enums configure approvals and infrastructure connection rules:

| Type | Fields |
| :--- | :--- |
| `ApprovalGroup` | `approvals_needed: u64` and `approvers: Approvers` |
| `Approvers` | `.Emails(Vec<str>)` or `.EmailList(str)` |
| `SshRules` | `usernames: Vec<str>`, `allow_email_alias: bool`, `capabilities: Option<SshCapabilities>` |
| `SshCapabilities` | `shell`, `exec`, `sftp`, and `local_port_forwarding` |
| `RdpRules` | `allowed_clipboard_local_to_remote_formats` and `allowed_clipboard_remote_to_local_formats` |
| `ClipboardFormat` | `.Text` or `.File` |

In `SshRules`, `usernames` defaults to `[]`, `allow_email_alias` defaults to `false`, and `capabilities` defaults to `.None`. All four `SshCapabilities` booleans default to `false`. Both `RdpRules` lists accept `Vec<ClipboardFormat>` and default to `[]`.

## Other Access resources

These functions declare resources that are **Untested**. They only follow Cloudflare's documentation, so try them on a stage without production traffic first. Plan and deploy refuse any change that would replace one of them. To make such a change, remove the resource from your code and deploy, then declare it again.

| Function | Declares | Status | Permission |
| :--- | :--- | :--- | :--- |
| `access_certificate` | A root CA that verifies client certificates (mTLS) | **Untested** | **Access: Mutual TLS Certificates Write** |
| `access_identity_provider` | A login method, such as SAML or a one-time PIN | **Untested** | **Access: Identity Providers Write** |
| `access_custom_page` | A page that Access shows to visitors, such as the login page | **Untested** | **Access: Custom Pages Write** |
| `access_idp_federation_grant` | The sharing of an identity provider with other accounts of the Cloudflare Organization | **Untested** | **Access: Identity Providers Write** |
| `access_user_population` | A named set of SCIM users | **Untested** | **Access: Organizations Write** |

```blood [infra/access.blood]
let _ = notation.cloudflare.access_certificate(
    id: "devices",
    name: "orders--prod--devices",
    certificate: devices_ca_pem,
    associated_hostnames: ["shop.example.com"],
)
let company_login = notation.cloudflare.access_identity_provider(
    id: "company",
    name: "Company login",
    type: .Saml,
    config: .{
        issuer_url: .Some("https://login.example.com"),
        sso_target_url: .Some("https://login.example.com/sso/saml"),
        idp_public_certs: .Some([signing_certificate_pem]),
    },
)
let _ = notation.cloudflare.access_custom_page(
    id: "refused",
    name: "orders--prod--refused",
    type: .Forbidden,
    contract_version: 0,
    custom_html: "<h1>Ask the support team for access</h1>",
)
let _ = notation.cloudflare.access_idp_federation_grant(
    id: "login",
    idp_id: .Output(company_login.identity_provider_id()),
)
let _ = notation.cloudflare.access_user_population(
    id: "suppliers",
    name: "Suppliers",
)
```

- **Certificates** need an Enterprise or pay-as-you-go Zero Trust plan. Deploy changes `name` and `associated_hostnames` in place, and refuses a new `certificate`. To renew a CA, declare a second certificate before you remove the first one. Cloudflare doesn't return the certificate, so deploy can't compare it with your code. `certificate_id()` returns the ID.
- **Identity providers** decide who can log in, so test the login before a policy depends on it. Pass the client secret of a provider such as Google or Okta as `client_secret`, which takes a [credential](../../core/secrets.md). Each update sends it again. Deploy can't notice that someone changed it, and refuses to remove it. Notation doesn't save or output the SCIM secret. After the first deploy with `scim_config`, select **Regenerate Secret** in the dashboard and copy the new one. An update removes the SCIM settings and the SAML certificate set if your code doesn't have them. Check the dashboard for a one-time PIN before you declare one, because Cloudflare doesn't document what a second create does. A delete stops its users from logging in, and deploy asks you to approve it. `identity_provider_id()` returns the ID.
- **Custom pages** need an Enterprise or pay-as-you-go Zero Trust plan. With a `contract_version` above 0, Access renders `custom_html` as a Liquid template. Assign the page to an application in Cloudflare, and remove it there before you delete the page. Deploy refuses a new `type`. `uid()` returns the ID.
- **Identity provider grants** do nothing until you also share the grant with the other accounts through Cloudflare's resource sharing. Deleting a grant immediately removes the identity provider from those accounts, and deploy asks you to approve it. Check that the identity provider has no grant before you declare one, because Cloudflare doesn't document what a second create does. `idp_federation_grant_id()` returns the ID.
- **User populations** don't include their users, which you manage in Cloudflare. Deleting a population loses its list of users, and deploy asks you to approve it. `user_population_id()` returns the ID.
