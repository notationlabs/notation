# Access

Cloudflare Access puts a login in front of your applications. An Access policy has the rules that decide who gets in. Notation manages reusable policies, which several applications can use, and some of the things that policies and applications refer to. It has no resource for the applications themselves.

Deploying these resources requires a `CLOUDFLARE_API_TOKEN` with a permission for each on the account (see [Cloudflare Overview](./overview.md)):

| Class | Manages | Permission |
| :--- | :--- | :--- |
| [`AccessPolicy`](#declare-a-policy) | The rules that decide who gets in | **Access: Policies Write** |
| [`AccessGroup`](#groups) | A set of rules that several policies share | **Access: Groups Write** |
| [`AccessTag`](#tags), **Untested** | A label for applications | **Access: Tags Write** |
| [`AccessCertificate`](#certificates), **Untested** | A CA that verifies client certificates | **Access: Mutual TLS Certificates Write** |
| [`AccessApplicationCa`](#application-cas), **Untested** | The key pair that signs SSH certificates for an application | **Access: Apps Write** |
| [`AccessIdpFederationGrant`](#identity-provider-grants), **Untested** | The sharing of an identity provider with other accounts | **Access: Identity Providers Write** |
| [`AccessUserPopulation`](#user-populations), **Untested** | A named set of SCIM users | **Access: Organizations Write** |

> **Some of these resources are Untested.** They only follow Cloudflare's documentation, so try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. To make such a change, remove the resource from your code and deploy, then declare it again.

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
| `{ group: { id } }` | An [Access group](#groups) |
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

## Groups

A group is a set of rules with a name. Several policies can use it, so you change the rules in a single place. Declare one with `access.AccessGroup`, and name its ID in a policy:

```ts [infra/access.ts]
export const engineers = new access.AccessGroup("group:engineers", {
  config: {
    GroupName: `${app}--${stage}--engineers`,
    Include: [{ email_domain: { domain: "example.com" } }],
    Require: [{ geo: { country_code: "GB" } }],
  },
});

export const wiki = new access.AccessPolicy("policy:wiki", {
  config: {
    PolicyName: `${app}--${stage}--wiki`,
    Decision: "allow",
    Include: [{ group: { id: engineers.outputRef("GroupId") } }],
  },
});
```

A group takes the same [rules](#rules) as a policy. Deploy changes the name and the rules in place, and restores them if someone changes them outside Notation. Every policy that uses the group then follows the new rules.

**Write each rule in the form that Cloudflare stores.** For example, write `192.0.2.1/32` and not `192.0.2.1`, and a country code in capitals. `AccessGroup` doesn't convert them as `AccessPolicy` does, so for another form each deploy updates the group again.

`IsDefault` makes the group the default group of the account. Deploy can't read this setting, so it doesn't notice when someone changes it outside Notation. Cloudflare doesn't document what happens to the setting when an update leaves it out. If the group is the default one, set `IsDefault: true` in your code.

Policies use the ID of a group, so deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve a delete. Cloudflare refuses to delete a group while a reusable policy uses it.

Cloudflare doesn't document whether two groups can have the same name. When a deploy stops while it creates a group, check the dashboard for an extra group.

## Tags

A tag is a label for applications. Users filter the App Launcher by it. `access.AccessTag` is **Untested**:

```ts [infra/access.ts]
export const finance = new access.AccessTag("tag:finance", {
  config: { TagName: "Finance" },
});
```

Add the tag to your applications by its name, in the dashboard or with Cloudflare's API. An application can have 25 tags.

**When you delete a tag, Cloudflare removes it from every application that has it.** Deploy asks you to approve the delete. Notation can't rename a tag, so deploy refuses a new `TagName`. Declare a second tag, move your applications to it, and then remove the first one.

Deploy refuses to take over a tag that already exists.

## Certificates

Access can ask visitors for a client certificate (mTLS). `access.AccessCertificate` is **Untested**. It uploads the root CA that must have signed the client certificates:

```ts [infra/access.ts]
export const devices = new access.AccessCertificate("certificate:devices", {
  config: {
    CertificateName: `${app}--${stage}--devices`,
    Certificate: devicesCaPem, // ← the CA in PEM format, without its private key
    AssociatedHostnames: ["shop.example.com"],
  },
});
```

The application also needs a policy with a `certificate` or `common_name` rule. Access mTLS needs an Enterprise or pay-as-you-go Zero Trust plan, and an account can have 50 certificates. It doesn't work for a Pages site or a public R2 bucket on a custom domain.

Deploy changes the name and the hostnames in place. Cloudflare can't change the certificate itself, so deploy refuses a new `Certificate`. To renew a CA, declare a second certificate before you remove the first one. Cloudflare doesn't return the certificate, so deploy can't compare it with your code.

## Application CAs

Access can sign short-lived SSH certificates for the visitors of an application. `access.AccessApplicationCa` is **Untested**. It creates the key pair that signs them:

```ts [infra/access.ts]
export const sshCa = new access.AccessApplicationCa("ca:ssh", {
  config: { AppId: "<application ID>" },
});
```

Copy the public key from the dashboard to the `TrustedUserCAKeys` of your SSH servers. Notation doesn't output it.

**When you delete a CA, you lose its key pair.** A new CA has another key, so your servers must trust the new one. Deploy asks you to approve the delete. Cloudflare sometimes answers a delete with error 500 and code 12055 and keeps the CA. Run the command again. Deleting the application also deletes its CA.

An application has at most one CA. Deploy refuses to take over one that already exists.

## Identity provider grants

The accounts of a Cloudflare Organization can share an identity provider. `access.AccessIdpFederationGrant` is **Untested**. It allows the sharing of an identity provider of this account:

```ts [infra/access.ts]
export const sharedLogin = new access.AccessIdpFederationGrant("grant:login", {
  config: { IdpId: "<identity provider ID>" },
});
```

The other accounts get the identity provider only after you also share the grant with them through Cloudflare's resource sharing. You can't share a one-time PIN or an identity provider that Cloudflare manages.

**Deleting a grant immediately removes the identity provider from all the other accounts**, and their policies that name it no longer match. Deploy asks you to approve the delete.

Check that the identity provider has no grant before you declare one. Cloudflare doesn't document what a second create does. If it returned the existing grant, deploy would manage it, and `notation destroy` would delete it.

## User populations

A user population is a named set of SCIM users. `access.AccessUserPopulation` is **Untested**:

```ts [infra/access.ts]
export const suppliers = new access.AccessUserPopulation("users:suppliers", {
  config: { UserPopulationName: "Suppliers" },
});
```

Notation manages the population, but not its users. Deploy changes the name in place. A name can't start or end with a space, because Cloudflare removes it and each deploy would then update the name again.

**When you delete a population, you lose its list of users.** Deploy asks you to approve the delete. Cloudflare refuses it while the population belongs to an application.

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

### Other Access resources

Each of these classes of `access` derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and deploy refuses to move one to another account.

| Class | Parameters | Output |
| :--- | :--- | :--- |
| `AccessGroup` | `GroupName` and `Include` are required. `Exclude` and `Require` default to `[]`. `IsDefault` is optional | `GroupId` |
| `AccessTag` | `TagName` is required and immutable | |
| `AccessCertificate` | `CertificateName`, `AssociatedHostnames` and `Certificate` are required. `Certificate` is immutable | `CertificateId` |
| `AccessApplicationCa` | `AppId` is required and immutable | |
| `AccessIdpFederationGrant` | `IdpId` is required and immutable | `IdpFederationGrantId` |
| `AccessUserPopulation` | `UserPopulationName` is required, at most 128 bytes in UTF-8 | `UserPopulationId` |
