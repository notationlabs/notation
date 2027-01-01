# Access

Cloudflare Access puts a login in front of your applications. An Access application says what is protected, and its policies decide who gets in. Notation manages the applications, reusable policies that several applications can use, and policies that belong to one application.

Deploying them requires a `CLOUDFLARE_API_TOKEN` with the **Access: Apps and Policies Write** permission on the account (see [Cloudflare Overview](./overview.md)). For only policies, **Access: Policies Write** is enough.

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

The policy has no effect until an [application](#protect-an-application) uses it.

`Decision` says what Access does with a visitor that matches the policy:

| `Decision` | Name in the dashboard | Effect |
| :--- | :--- | :--- |
| `"allow"` | Allow | Lets the visitor in after a login |
| `"deny"` | Block | Keeps the visitor out |
| `"non_identity"` | Service Auth | Lets in a request with a credential that needs no login, such as a service token |
| `"bypass"` | Bypass | Turns Access off for the request |

A visitor matches the policy when they match at least one rule of `Include`, all rules of `Require` and no rule of `Exclude`.

## Protect an application

Declare an application with `access.AccessApplication`, and give it the policy. This puts a login in front of an admin page:

```ts [infra/access.ts]
export const admin = new access.AccessApplication("application:admin", {
  config: {
    AppName: `${app}--${stage}--admin`,
    Type: "self_hosted",
    Domain: "admin.example.com", // ← in a zone of the account
    Policies: [staff.outputRef("PolicyId")],
  },
});
```

`Policies` lists reusable policies in the order in which Access evaluates them. Access evaluates every `non_identity` and `bypass` policy before the `allow` and `deny` ones, whatever the order. **An application without policies lets nobody in.**

Access protects the hostname some seconds after the deploy. Until then, requests reach the origin without a login, so deploy the application before you publish the origin. The origin should also check the JWT that Access sends with each request. Its audience must be the output `Aud`.

To protect more than one hostname, or something other than a hostname, set `Destinations`:

| Destination | Protects |
| :--- | :--- |
| `{ type: "public", uri, overrides? }` | A hostname, and optionally a path. `overrides` lists paths that are open to everyone, such as `{ path_pattern: "/health", behavior: "public" }` |
| `{ type: "private", cidr, port_range?, l4_protocol?, vnet_id? }` | A range of private addresses. Use `hostname` in place of `cidr` for a private hostname |
| `{ type: "worker", worker_id }` | A Worker, by its tag. `preview_worker` protects its previews |

A path covers the paths below it, and `*` matches any characters.

### Types of application

`Type` decides which parameters an application can have. Cloudflare ignores the others without an error, so `notation plan` fails for them.

| `Type` | Use it for |
| :--- | :--- |
| `"self_hosted"` | A website or an API |
| `"ssh"`, `"vnc"` | A terminal or a desktop in the browser |
| `"rdp"` | A Windows desktop in the browser. `TargetCriteria` selects the servers |
| `"infrastructure"` | Servers that users reach with their own SSH client. Needs `TargetCriteria`, and takes only [policies of its own](#a-policy-for-one-application) |
| `"saas"` | A service that logs users in through Access with SAML. Needs `SamlApp` |
| `"bookmark"` | A link in the App Launcher. Its `Domain` is a URL. It can't have `Policies` |

Notation doesn't support the other types, or a `saas` application with OIDC. Cloudflare returns the client secret of an OIDC application only once, when it creates the application, and Notation would lose it.

Give a `saas` application the values from your service provider. Then configure the provider with the outputs `SsoEndpoint`, `IdpEntityId` and `PublicKey`:

```ts [infra/access.ts]
export const wiki = new access.AccessApplication("application:wiki", {
  config: {
    AppName: `${app}--${stage}--wiki`,
    Type: "saas",
    Policies: [staff.outputRef("PolicyId")],
    SamlApp: {
      sp_entity_id: "https://wiki.example.net",
      consumer_service_url: "https://wiki.example.net/saml/acs",
      name_id_format: "email",
    },
  },
});
```

### Change or delete an application

Deploy updates an application in place. It refuses to replace one, and Cloudflare can't change an application to or from `"saas"`.

**When you delete an application, everyone can reach its origin within seconds.** The delete also removes the application's audience tag, its own policies and its certificate authority. Deploy asks for approval first.

Deploy never takes over an existing application. It fails when another application already protects the hostname and path. If an earlier deploy stopped while it created the application, delete that application in the dashboard and deploy again. For an application without a public hostname, the next deploy can create a second one instead, and prints a warning.

## A policy for one application

`access.AccessApplicationPolicy` makes a policy that belongs to one application. An `infrastructure` application takes only such policies. For other applications, prefer a reusable `AccessPolicy`.

This lets operators log in to a database server over SSH:

```ts [infra/access.ts]
export const servers = new access.AccessApplication("application:servers", {
  config: {
    AppName: `${app}--${stage}--servers`,
    Type: "infrastructure",
    TargetCriteria: [
      {
        port: 22,
        protocol: "SSH",
        target_attributes: { hostname: [`${app}--${stage}--database`] },
      },
    ],
  },
});

export const operators = new access.AccessApplicationPolicy("policy:operators", {
  config: {
    AppId: servers.outputRef("AppId"),
    PolicyName: "Operators",
    Precedence: 10, // ← the lowest is evaluated first
    Decision: "allow",
    Include: [{ email: { email: "operator@example.com" } }],
    ConnectionRules: { ssh: { usernames: ["ubuntu"] } },
  },
});
```

To select an [`InfrastructureTarget`](./infrastructure-targets.md), use its `Hostname` in `target_attributes`.

Each policy of an infrastructure application needs the decision `"allow"` and `ConnectionRules.ssh`. It can't have the rule `everyone`, an `ip` rule or a `SessionDuration`. `notation plan` doesn't check this, so the deploy fails.

Two policies of an application can't have the same `Precedence`. Leave gaps, such as `10` and `20`, so that you can add a policy in between. When a deploy moves a policy past others, Cloudflare also shifts the numbers of those others by 1. They stay in the same order, and the next deploy sets their numbers back.

Don't combine such policies with `Policies` of the application if you can avoid it. While an application has its own policies, deploy refuses to change its `Policies`, because Cloudflare could delete or reorder its own ones.

Cloudflare deletes these policies with the application. A change to `AppId` creates the policy in the new application, and then deletes the old one.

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

### `AccessApplication`

`access.AccessApplication` (`cloudflare/access/AccessApplication`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters. Without a list of types, all types except `"infrastructure"` and `"bookmark"` take the parameter.

| Parameter | Description |
| :--- | :--- |
| `AppName` | Required name. All types |
| `Type` | Required [type](#types-of-application) |
| `Domain` | The hostname in lowercase, and optionally a path. With `Destinations`, the one that the App Launcher links to. For `"bookmark"`, a URL. Not for `"saas"` |
| `Destinations` | What the application protects, if that is more than `Domain`. Only for `"self_hosted"`, `"ssh"`, `"vnc"` and `"rdp"` |
| `Policies` | The IDs of reusable policies, in their order |
| `SessionDuration` | How long a session lasts, such as `30m` or `2h45m`. Defaults to `24h`. Also for `"infrastructure"` |
| `AllowedIdps` | The IDs of the identity providers that a visitor can choose. Defaults to all |
| `AutoRedirectToIdentity` | Whether a visitor goes straight to the identity provider. Needs exactly one in `AllowedIdps`. Defaults to `false` |
| `CustomDenyMessage` | What a visitor that is refused reads |
| `CustomDenyUrl` | Where a visitor goes when a rule about their identity refuses them |
| `CustomNonIdentityDenyUrl` | Where a visitor goes when another rule refuses them |
| `Tags` | The names of Access tags, which must exist. Also for `"bookmark"` |
| `AppLauncherVisible` | Whether the App Launcher shows the application. Defaults to `true`. Also for `"bookmark"` |
| `LogoUrl` | The logo in the App Launcher. Also for `"bookmark"` |
| `TargetCriteria` | The infrastructure targets, each entry with a `port`, a `protocol`, and either `target_attributes` or `include`. With `include`, an entry can also have `require` and `exclude`. Only for `"infrastructure"` with the protocol `SSH`, and `"rdp"` with `RDP` |
| `SamlApp` | How the service logs in: `sp_entity_id`, `consumer_service_url`, and optionally `name_id_format`, `default_relay_state`, `name_id_transform_jsonata` and `saml_attribute_transform_jsonata`. Only for `"saas"` |

Only `"self_hosted"`, `"ssh"`, `"vnc"` and `"rdp"` take these:

| Parameter | Description |
| :--- | :--- |
| `CorsHeaders` | How Access answers CORS preflight requests, with Cloudflare's own names such as `allowed_origins` and `allow_all_methods` |
| `OptionsPreflightBypass` | Whether CORS preflight requests reach the origin without a login. Not with `CorsHeaders`. Defaults to `false` |
| `ServiceAuth401Redirect` | Whether a request with a refused service token gets the status 401 and not 403. Defaults to `false` |
| `ReadServiceTokensFromHeader` | `"Authorization"` to also read a service token from that header |
| `EnableBindingCookie` | Whether a second cookie binds the session to the browser. Defaults to `false` |
| `HttpOnlyCookieAttribute` | Whether the session cookie is HttpOnly. Defaults to `true` |
| `SameSiteCookieAttribute` | `"strict"`, `"lax"` or `"none"` |
| `PathCookieAttribute` | Whether the cookie is limited to the path of the application. Defaults to `false` |
| `EagerRedirectCookieSetting` | Whether a login sets the cookie on every hostname of the application. Defaults to `true` |
| `AllowIframe` | Whether the login page can be shown in an iframe. Defaults to `false` |
| `SkipInterstitial` | Whether `cloudflared` logs in without a confirmation page. Defaults to `false` |

It outputs `AppId` and `Aud`. A `"saas"` application also outputs `SsoEndpoint`, `IdpEntityId` and `PublicKey`.

`notation plan` finds a parameter that was changed outside Notation, and the next deploy restores it. Deploy doesn't manage these settings, and keeps them in an update: the OAuth server, custom pages, the application's own MFA, authentication with the Cloudflare One Client, the algorithm of the JWT, isolation in the App Launcher, and policies that belong only to the application. Deploy refuses to update an application that provisions users with SCIM.

### `AccessApplicationPolicy`

`access.AccessApplicationPolicy` (`cloudflare/access/AccessApplicationPolicy`) accepts the parameters of [`AccessPolicy`](#accesspolicy), and these:

| Parameter | Description |
| :--- | :--- |
| `AppId` | Required. The `AppId` of the application. A change replaces the policy |
| `Precedence` | Required whole number from 1. Access evaluates the lowest first, within the groups that `Decision` gives |

It outputs `PolicyId`.
