# Access

A reusable Cloudflare Access policy decides who can reach the applications that use it. Grant the deployment token **Access Policies Write** on the [Cloudflare account](./overview.md). Attach the policy to an application in the dashboard or through the [Access API](https://developers.cloudflare.com/api/resources/zero_trust/subresources/access/subresources/applications/). Notation manages the policy. It leaves the applications and their attachments to you.

## Declare a policy

Allow visitors who log in with an `example.com` address, except for one contractor. The session lasts 12 hours.

```blood [infra/access.blood]
let staff = cloudflare.access_policy(
    id: "policy:staff",
    name: "shop--dev--staff",
    decision: .Allow,
    include: [.EmailDomain("example.com")],
    exclude: [.Email("contractor@example.com")],
    session_duration: .Some("12h"),
)
```

The result is an output for `PolicyId`. Keep `id` stable across deployments. `name` is the dashboard label, up to 150 UTF-8 bytes. Names can repeat.

Visitors must match at least one `include` rule, no `exclude` rule and every `require` rule. The latter two lists default to empty. Choose a decision explicitly.

| Decision | Dashboard | What happens on a match |
| --- | --- | --- |
| `.Allow` | Allow | The visitor can enter after login |
| `.Deny` | Block | Access refuses the request |
| `.NonIdentity` | Service Auth | A credential such as a service token can grant access without login |
| `.Bypass` | Bypass | The request skips Access |

`session_duration` overrides the application's session duration. Combine `h`, `m`, `s`, `ms`, `us` or `ns`, as in `.Some("2h45m")`.

## Choose rules

The members of `cloudflare.AccessRule` use the same policy fields as the TypeScript provider.

| Rule | Matches |
| --- | --- |
| `.Everyone` | Every visitor |
| `.Email(address)`, `.EmailDomain(domain)`, `.EmailList(id)` | An address, a domain without `@` or `*`, or a Gateway email list |
| `.Group(id)` | An Access group |
| `.Ip(address)`, `.IpList(id)`, `.Geo(code)` | A host or CIDR range, Gateway IP list or two-character country code |
| `.AnyValidServiceToken`, `.ServiceToken(id)` | Any valid account service token or a particular token |
| `.ServiceTokenTag { key, value }` | A tag on a service token |
| `.LinkedAppToken(id)` | An OAuth token issued by another Access application |
| `.Certificate`, `.CommonName(name)` | A client certificate or its common name |
| `.DevicePosture { integration_uid, account_id }` | A device posture check, optionally in another account |
| `.LoginMethod(id)`, `.AuthMethod(method)` | An identity provider or an authentication method it reports |
| `.AuthContext { id, ac_id, identity_provider_id }` | A Microsoft Entra authentication context |
| `.AzureAd { id, identity_provider_id }` | A Microsoft Entra group |
| `.GithubOrganization { name, team, identity_provider_id }` | A GitHub organization and optionally a team |
| `.Gsuite { email, identity_provider_id }`, `.Okta { name, identity_provider_id }` | A Google Workspace or Okta group |
| `.Saml { attribute_name, attribute_value, identity_provider_id }` | A SAML attribute |
| `.Oidc { claim_name, claim_value, identity_provider_id }` | An OIDC claim |
| `.ExternalEvaluation { evaluate_url, keys_url }` | A decision from an external API |
| `.UserRiskScore([.High, .Medium])` | One or more distinct scores from `.Low`, `.Medium`, `.High` and `.Unscored` |
| `.CloudflareAccountMember(account_id)` | Membership of a Cloudflare account |

Use `.Some(value)` or `.None` for `account_id`, `team` and the optional `identity_provider_id` in GitHub, SAML and OIDC rules. Verify the IDs of lists, device posture checks and login methods. Cloudflare can accept an ID that doesn't exist.

- Use `.AuthContext` only in `require` and `.ServiceTokenTag` only with `.NonIdentity`.
- `.NonIdentity` and `.Bypass` decide without a login. They cannot use login rules such as `.Email` and `.Okta`. `.Bypass` also refuses `.AnyValidServiceToken` and `.Certificate`.
- Write IPv4 as `192.0.2.1` or `192.0.2.0/24`. Cloudflare can turn an IPv4-mapped IPv6 address into a much wider range, so the declaration rejects it. Plan shows the network without the host bits.

## Ask for a reason or an approval

Require a reason and one approval per session for production access.

```blood [infra/access.blood]
let production = cloudflare.access_policy(
    id: "policy:production",
    name: "shop--prod--operations",
    decision: .Allow,
    include: [.EmailDomain("example.com")],
    purpose_justification_required: true,
    purpose_justification_prompt: .Some("Which incident are you investigating?"),
    approval_required: true,
    approval_groups: [.{
        approvals_needed: 1,
        approvers: .Emails(["lead@example.com"]),
    }],
)
```

Only `.Allow` can require a reason. The prompt can use up to 500 UTF-8 bytes. Approval requires a reason, and approval groups require `approval_required: true`. An approval group takes a nonempty list of email addresses or `.EmailList(uuid)` for a Gateway list. Request at least one approval and no more than the number of explicit addresses.

## Limit SSH and RDP

For an infrastructure application, add the following options to `cloudflare.access_policy`.

```blood [infra/access.blood]
ssh: .Some(.{
    usernames: ["deploy"],
    capabilities: .Some(.{ shell: true, exec: true }),
}),
rdp: .Some(.{
    allowed_clipboard_local_to_remote_formats: [.Text],
    allowed_clipboard_remote_to_local_formats: [.Text, .File],
}),
```

Give SSH at least one Unix username or set `allow_email_alias: true` to allow the part of the email before `@`. Omitting `capabilities` permits shell, commands and SFTP. With explicit capabilities, choose at least one of `shell`, `exec`, `sftp` and `local_port_forwarding`. The others default to false.

## Change or delete a policy

A change reaches every application using this policy. Deploy restores declared settings after an outside edit and preserves isolation, independent MFA and the resolution account. To move to another account, use a separate stage. Detach a policy from its applications before removing the declaration or running [destroy](../../cli/destroy.md).

If the provider created the policy but the CLI lost its ID, the next deploy warns and creates another policy. Check the IDs in the dashboard before deleting an unused duplicate. A policy has no effect until an application uses it.
