# Access

Cloudflare Access puts a login in front of your applications. An Access policy has the rules that decide who gets in. Notation manages reusable policies, which several applications can use. It has no resource for the applications themselves.

Deploying a policy requires a `CLOUDFLARE_API_TOKEN` with the **Access: Policies Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Declare a policy

Declare a policy with `access.AccessPolicy` from `@notation/cloudflare/resources`. This policy lets in everyone with an `example.com` email address, except for one person:

```ts [infra/access.ts]
import { deployment } from "@notation/core";
import { access } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const staff = new access.AccessPolicy("policy:staff", {
  config: {
    PolicyName: `${app}--${stage}--staff`,
    Decision: "allow",
    Include: [{ email_domain: { domain: "example.com" } }],
    Exclude: [{ email: { email: "contractor@example.com" } }],
    SessionDuration: "12h",
  },
});
```

The policy has no effect until an application uses it. Add it to the application in the Cloudflare dashboard, or with [Cloudflare's API](https://developers.cloudflare.com/api/resources/zero_trust/subresources/access/subresources/applications/).

`Decision` says what Access does with a visitor that matches the policy:

| `Decision` | Name in the dashboard | Effect |
| :--- | :--- | :--- |
| `"allow"` | Allow | Lets the visitor in after a login |
| `"deny"` | Block | Keeps the visitor out |
| `"non_identity"` | Service Auth | Lets in a request with a credential that needs no login, such as a service token |
| `"bypass"` | Bypass | Turns Access off for the request |

A visitor matches the policy when they match at least one rule of `Include`, all rules of `Require` and no rule of `Exclude`.

## Rules

A rule is an object with one member, which names the kind of the rule. The names are the same as in Cloudflare's API:

| Rule | Matches |
| :--- | :--- |
| `{ everyone: {} }` | Every visitor |
| `{ email: { email } }` | One email address |
| `{ email_domain: { domain } }` | The email addresses of a domain, such as `example.com` |
| `{ email_list: { id } }` | A Gateway list of email addresses |
| `{ group: { id } }` | An Access group |
| `{ ip: { ip } }` | An IP address, or a range such as `192.0.2.0/24` |
| `{ ip_list: { id } }` | A Gateway list of IP addresses |
| `{ geo: { country_code } }` | A country, such as `GB` |
| `{ any_valid_service_token: {} }` | Any service token of the account |
| `{ service_token: { token_id } }` | One service token |
| `{ service_token_tag: { key, value } }` | The service tokens with a tag |
| `{ linked_app_token: { app_uid } }` | An OAuth token that another Access application issued |
| `{ certificate: {} }` | Any valid client certificate |
| `{ common_name: { common_name } }` | The common name of a client certificate |
| `{ device_posture: { integration_uid, account_id? } }` | A device posture check that passes |
| `{ login_method: { id } }` | An identity provider |
| `{ auth_method: { auth_method } }` | An authentication method that the identity provider reports, such as `mfa` |
| `{ auth_context: { id, ac_id, identity_provider_id } }` | An authentication context of Microsoft Entra ID |
| `{ azureAD: { id, identity_provider_id } }` | A group of Microsoft Entra ID |
| `{ "github-organization": { name, team?, identity_provider_id? } }` | A GitHub organization, or a team in it |
| `{ gsuite: { email, identity_provider_id } }` | A group of Google Workspace |
| `{ okta: { name, identity_provider_id } }` | An Okta group |
| `{ saml: { attribute_name, attribute_value, identity_provider_id? } }` | An attribute of a SAML identity |
| `{ oidc: { claim_name, claim_value, identity_provider_id? } }` | A claim of an OIDC identity |
| `{ external_evaluation: { evaluate_url, keys_url } }` | A visitor that your own API accepts |
| `{ user_risk_score: { user_risk_score } }` | A list of risk scores: `low`, `medium`, `high` and `unscored` |
| `{ cloudflare_account_member: { account_id? } }` | A member of a Cloudflare account |

Some rules don't fit every decision:

- A `non_identity` policy can't have a rule about the visitor's identity, such as `email`, `login_method` or `okta`.
- A `bypass` policy can't have those rules either, nor `any_valid_service_token`, `certificate` or `service_token_tag`.
- Only a `non_identity` policy can have `service_token_tag`.
- Only `Require` can have `auth_context`.

`notation plan` fails when a rule doesn't fit. It doesn't check `gsuite` and `linked_app_token` rules, or the rules inside an Access group, so for those the deploy can fail instead.

To manage a Gateway list in code, declare a [`GatewayList`](./gateway.md) and use its `ListId` as the `id`.

Cloudflare accepts a list, a device posture check or a login method that doesn't exist, so check the ID. Cloudflare also refuses to delete an Access group or a service token while a policy has a rule for it.

Write an IPv4 address as IPv4. Deploy refuses `::ffff:192.0.2.1`, because Cloudflare accepts it but stores it as the range `::/32`, which doesn't match a visitor with that address. In `Exclude`, such a rule wouldn't keep the visitor out.

## Ask for a reason or an approval

An `allow` policy can ask each visitor for a reason, and can make them wait for an approver:

```ts [infra/access.ts]
export const production = new access.AccessPolicy("policy:production", {
  config: {
    PolicyName: `${app}--${stage}--production`,
    Decision: "allow",
    Include: [{ email_domain: { domain: "example.com" } }],
    PurposeJustificationRequired: true,
    PurposeJustificationPrompt: "Which ticket is this for?",
    ApprovalRequired: true,
    ApprovalGroups: [
      { approvals_needed: 1, email_addresses: ["lead@example.com"] },
    ],
  },
});
```

`ApprovalGroups` need `ApprovalRequired`, which in turn needs `PurposeJustificationRequired`.

## Change or delete a policy

Deploy updates a policy in place. The change reaches every application that uses the policy within seconds.

Cloudflare doesn't delete a policy while an application uses it, so deploy and `notation destroy` fail. Remove the policy from its applications, and run the command again.

A change to `CLOUDFLARE_ACCOUNT_ID` always fails. Set it back, or deploy to another stage.

## Policies that already exist

Two policies can have the same name, so deploy doesn't look for an existing one. It creates another policy, and leaves the existing one as it is.

When a deploy stops while it creates a policy, the next deploy creates the policy again, and prints a warning. The account can then have two policies with the name. The extra one has no effect, because no application uses it. Delete it in the dashboard.

## Reference

### `AccessPolicy`

`access.AccessPolicy` (`cloudflare/access/AccessPolicy`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `PolicyName` | Required name, at most 150 bytes in UTF-8 |
| `Decision` | Required. `"allow"`, `"deny"`, `"non_identity"` or `"bypass"` |
| `Include` | Required list of at least one rule. A visitor must match at least one of them |
| `Exclude` | List of rules. A visitor must match none of them |
| `Require` | List of rules. A visitor must match all of them |
| `SessionDuration` | How long a visitor's session lasts, such as `30m` or `2h45m`. It replaces the session duration of the application |
| `PurposeJustificationRequired` | Whether a visitor must write a reason. Only for `"allow"`. Defaults to `false` |
| `PurposeJustificationPrompt` | The text above the field for the reason, at most 500 bytes in UTF-8 |
| `ApprovalRequired` | Whether an approver must let the visitor in for each session. Defaults to `false` |
| `ApprovalGroups` | Who can approve. Needs `ApprovalRequired`. Each group has `approvals_needed`, and either `email_addresses` or the `email_list_uuid` of a Gateway list |
| `ConnectionRules` | What a visitor can do on a target of an infrastructure application, as `ssh` and `rdp` |

`ConnectionRules` has these members:

| Member | Description |
| :--- | :--- |
| `ssh.usernames` | The Unix users that the visitor can log in as. Required, unless `ssh.allow_email_alias` is `true` |
| `ssh.allow_email_alias` | Whether the visitor can also log in as the name before the `@` of their email address. Defaults to `false` |
| `ssh.capabilities` | What the visitor can do: `shell`, `exec`, `sftp` and `local_port_forwarding`. At least one must be `true`, and one that you leave out is `false`. Without `capabilities`, Access allows a shell, commands and SFTP |
| `rdp.allowed_clipboard_local_to_remote_formats` | What the visitor can paste into the target: `text` and `file` |
| `rdp.allowed_clipboard_remote_to_local_formats` | What the visitor can copy from the target: `text` and `file` |

It outputs `PolicyId`.

`notation plan` finds a policy that was changed or deleted outside Notation, and the next deploy restores it. This also clears a parameter that your code doesn't set, such as a session duration that was set in the dashboard.

`AccessPolicy` has no parameters for browser isolation, for the independent MFA of a policy, or for the account that resolves the policy's identities. Deploy doesn't notice when they change outside Notation, and keeps them when it updates the policy.

Cloudflare rewrites some values when it stores them. For example, it stores the address `192.0.2.1` as `192.0.2.1/32`. Deploy makes the same change before it compares a policy with your code, so a rule in the plan can look different from your code.
