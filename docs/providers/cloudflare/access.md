# Access

Cloudflare Access puts a login in front of your applications. An Access application says what is protected, and its policies decide who gets in. Notation manages the applications, reusable policies that several applications can use, policies that belong to one application, and some of the things that they refer to.

Deploying these resources requires a `CLOUDFLARE_API_TOKEN` with a permission for each on the account (see [Cloudflare Overview](./overview.md)):

| Class | Manages | Permission |
| :--- | :--- | :--- |
| [`AccessApplication`](#protect-an-application) | What is protected, and by which policies | **Access: Apps and Policies Write** |
| [`AccessApplicationPolicy`](#a-policy-for-one-application) | A policy that belongs to one application | **Access: Apps and Policies Write** |
| [`AccessPolicy`](#declare-a-policy) | The rules that decide who gets in | **Access: Policies Write** |
| [`AccessGroup`](#groups) | A set of rules that several policies share | **Access: Groups Write** |
| [`AccessTag`](#tags), **Untested** | A label for applications | **Access: Tags Write** |
| [`AccessCertificate`](#certificates), **Untested** | A CA that verifies client certificates | **Access: Mutual TLS Certificates Write** |
| [`AccessApplicationCa`](#application-cas), **Untested** | The key pair that signs SSH certificates for an application | **Access: Apps Write** |
| [`AccessIdentityProvider`](#identity-providers), **Untested** | A login method, such as SAML or a one-time PIN | **Access: Identity Providers Write** |
| [`AccessCustomPage`](#custom-pages), **Untested** | A page that Access shows to visitors, such as the login page | **Access: Custom Pages Write** |
| [`AccessMcpServer`](#mcp-servers), **Untested** | An MCP server that portals offer | **MCP Portals Write** |
| [`AccessMcpPortal`](#mcp-portals), **Untested** | One endpoint for several MCP servers | **MCP Portals Write** |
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
export const helpdesk = new access.AccessApplication("application:helpdesk", {
  config: {
    AppName: `${app}--${stage}--helpdesk`,
    Type: "saas",
    Policies: [staff.outputRef("PolicyId")],
    SamlApp: {
      sp_entity_id: "https://helpdesk.example.net",
      consumer_service_url: "https://helpdesk.example.net/saml/acs",
      name_id_format: "email",
    },
  },
});
```

### Change or delete an application

Deploy updates an application in place. It refuses to replace one, and Cloudflare can't change an application to or from `"saas"`.

**Deploy refuses an update that would remove a limit that your code never had.** These are `AllowedIdps`, a shorter `SessionDuration`, a destination, `TargetCriteria`, a linked policy that denies, and the settings that protect the cookie. The error names the limit. Add it to your code, or remove it in the dashboard. Until then, deploy can't change the application, and also fails when your code hasn't changed. An update still sends all the settings in your code, so it [can undo](../../core/reconciliation.md#changes-that-an-update-can-undo) a stricter value that someone set. If you also changed the code of the resource, plan doesn't show this.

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

**Deploy refuses an update that would remove a limit that your code never had**, such as an `Exclude` or `Require` rule, an approval or a session duration that someone added in the dashboard. The error names the limit. Add it to your code, or remove it in the dashboard. Until then, deploy can't change the policy, and also fails when your code hasn't changed. The same is true for an `AccessApplicationPolicy`. If the policy has the decision `"deny"`, deploy removes such an `Exclude` or `Require` rule, because the rule lets someone in.

**An update can still undo a stricter rule.** It sends all the rules in your code, so a person or a group that someone took out of `Include` can get access again. If you also changed the code of the resource, plan doesn't show this. See [Changes that an update can undo](../../core/reconciliation.md#changes-that-an-update-can-undo).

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

A group takes the same [rules](#rules) as a policy. Deploy changes the name and the rules in place. If someone changes the name or `Include` outside Notation, the next deploy restores them. Every policy that uses the group then follows the new rules.

**Deploy refuses an update that would remove an `Exclude` or `Require` rule that your code never had.** Add the rule to your code, or remove it in the dashboard. Until then, deploy can't change the group, and also fails when your code hasn't changed. If someone takes a person out of `Include`, an update [can undo that](../../core/reconciliation.md#changes-that-an-update-can-undo). If you also changed the code of the resource, plan doesn't show this.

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

Add the tag to an [application](#protect-an-application) with `Tags: [finance.outputRef("TagName")]`. An application can have 25 tags.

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
  config: { AppId: servers.outputRef("AppId") }, // ← an AccessApplication
});
```

Copy the public key from the dashboard to the `TrustedUserCAKeys` of your SSH servers. Notation doesn't output it.

**When you delete a CA, you lose its key pair.** A new CA has another key, so your servers must trust the new one. Deploy asks you to approve the delete. Cloudflare sometimes answers a delete with error 500 and code 12055 and keeps the CA. Run the command again. Deleting the application also deletes its CA.

An application has at most one CA. Deploy refuses to take over one that already exists.

## Identity providers

An identity provider is a login method that Access offers to visitors. `access.AccessIdentityProvider` is **Untested**, and it decides who can log in, so test the login before a policy depends on it. This one uses SAML:

```ts [infra/access.ts]
export const companyLogin = new access.AccessIdentityProvider("login:company", {
  config: {
    IdentityProviderName: "Company login",
    Type: "saml",
    Config: {
      issuer_url: "https://login.example.com",
      sso_target_url: "https://login.example.com/sso/saml",
      idp_public_certs: [signingCertificatePem],
      attributes: ["groups"],
    },
  },
});
```

`Config` depends on `Type`, and Notation doesn't check that they fit. A one-time PIN has the type `"onetimepin"` and the config `{}`. Use the output `IdentityProviderId` in the `AllowedIdps` of an [application](#protect-an-application) or in a `login_method` rule.

A provider such as Google, GitHub or Okta gives you a client ID and a client secret. Set the environment variable `GOOGLE_CLIENT_SECRET` to the secret where you run deploy, and pass it as `ClientSecret`, next to `Config`:

```ts [infra/login.ts]
import { sources } from "@notation/std/resources";

const googleSecret = new sources.Env("google-client-secret", {
  config: { key: "GOOGLE_CLIENT_SECRET", version: "1" }, // ← see below
});

export const googleLogin = new access.AccessIdentityProvider("login:google", {
  config: {
    IdentityProviderName: "Google",
    Type: "google",
    Config: { client_id: "1234.apps.googleusercontent.com" },
    ClientSecret: googleSecret.credentials.value,
  },
});
```

`ClientSecret` must be a [credential](../../core/secrets.md). Plan refuses plain text, because Notation would save it in the state.

**Change `version` each time you change the identity provider.** It isn't documented if Cloudflare keeps the secret when an update leaves it out, so each update has to send it. Deploy only has the value when the credential changes, and refuses the update otherwise. The secret itself can stay the same. Without `version` and `track`, deploy updates the identity provider each time.

Cloudflare doesn't return the secret, so deploy can't notice that someone changed it. Deploy also refuses to remove `ClientSecret`. Declare another identity provider instead.

`ScimConfig` lets the identity provider update and remove users. **Cloudflare shows the SCIM secret only once, and Notation doesn't save or output it.** After the first deploy with SCIM, open the identity provider in the dashboard, select **Regenerate Secret**, and copy the endpoint and the new secret from there.

**Deploy refuses an update that would remove a setting that your code never had**, such as the SCIM settings, or `restrict_to_account_members` in `Config`. Without SCIM, users that you remove from the identity provider can keep their access. The error names the setting. Add it to your code, or remove it in the dashboard. An update still sends all the settings in your code, so it [can undo](../../core/reconciliation.md#changes-that-an-update-can-undo) a stricter value that someone set. If you also changed the code of the resource, plan doesn't show this.

If `Config` has a setting that your code doesn't have, plan shows it, and deploy also fails when your code hasn't changed. Cloudflare can also add such a setting itself. Add it to your code as Cloudflare returns it.

**When you delete an identity provider, its users can't log in with it**, and policies that name its ID no longer match. Deploy asks you to approve the delete. Cloudflare refuses it while the identity provider has a [grant](#identity-provider-grants). Cloudflare doesn't document what happens when you create a second provider of the same kind. A new Zero Trust organization already has one of the type `"cloudflare"`, so don't declare that type, and check the dashboard for a one-time PIN before you declare one.

## Custom pages

Access can show your own HTML when a visitor logs in or is refused. `access.AccessCustomPage` is **Untested**, and needs a pay-as-you-go or Enterprise plan of Zero Trust:

```ts [infra/access.ts]
export const refused = new access.AccessCustomPage("page:refused", {
  config: {
    CustomPageName: `${app}--${stage}--refused`,
    Type: "forbidden",
    ContractVersion: 0, // ← serves the HTML as it is
    CustomHtml: "<h1>Ask the support team for access</h1>",
  },
});
```

With a `ContractVersion` above 0, Access renders `CustomHtml` as a Liquid template. A `"login"` page then needs exactly one `<cf-access-authbox></cf-access-authbox>`, and an `"interstitial"` page exactly one `<cf-access-cli-approval></cf-access-cli-approval>`, outside conditions and loops. If a template can't be rendered safely, Access shows its built-in page.

Notation doesn't assign a page to an application. Do that in Cloudflare with the output `Uid`. Deploy changes the HTML in place, for every application that uses the page. If each deploy updates the page again, Cloudflare has cleaned up the HTML. Write it in your code as Cloudflare returns it.

Remove the page from its applications and from the account's defaults before you delete it. Deploy asks you to approve the delete, and refuses a new `Type`.

## MCP servers

A portal offers the tools of Model Context Protocol (MCP) servers. `access.AccessMcpServer` is **Untested**. It registers a server with Access:

```ts [infra/access.ts]
export const docsServer = new access.AccessMcpServer("mcp:docs", {
  config: {
    McpServerId: "docs",
    McpServerName: "Documentation",
    Hostname: "https://mcp.example.com/mcp", // ← a URL
    AuthType: "unauthenticated",
  },
});
```

**Policies of a server only decide whether portals show it.** Someone who is refused can still connect to its own URL, so protect that too.

A server with the `AuthType` `"bearer"` takes its token in `AuthCredentials`, or a JSON object of headers. One with `"oauth"` needs an administrator to log in from the dashboard before Cloudflare reads its tools. To use your own OAuth client, set `AuthCredentials` to a JSON object with `auth_mode` `"manual"`, and its secret as `ClientSecret`. Deploy hides both values and never reads them back, so it doesn't notice when someone changes them. Take them from a [source](./secrets.md) to keep them out of your code.

Cloudflare keeps the credentials, `XaaMode` and `AutomaticXaaEnabled` when an update leaves them out, so deploy refuses to remove them from a server. Nor can you remove `Description`, only change it. It also refuses a new `McpServerId`, `AuthType` or `Hostname`. Deploy doesn't wait until Cloudflare has read the tools, or start that again. Check the server's status in the dashboard.

Deploy refuses to take over a server that already exists. A delete loses the registration and its credentials, so deploy asks you to approve it.

## MCP portals

`access.AccessMcpPortal` is **Untested**. It gives MCP clients one endpoint for several servers:

```ts [infra/access.ts]
export const tools = new access.AccessMcpPortal("portal:tools", {
  config: {
    McpPortalId: "tools",
    McpPortalName: "Company tools",
    Hostname: "tools.example.com", // ← in an active zone of Cloudflare
    Servers: [
      {
        server_id: docsServer.outputRef("McpServerId"),
        default_disabled: false,
        on_behalf: false,
      },
    ],
  },
});
```

Cloudflare creates an Access application for each portal. Notation doesn't manage that application, so **set its policies and login methods in Cloudflare before you share the address**.

**Deploy refuses an update that would turn off a `SecureWebGateway` that someone turned on in the dashboard**, if your code doesn't have it. This is also true for an `AccessMcpServer`. An update sends the lists in your code, so a tool or a server that someone turned off [can come back](../../core/reconciliation.md#changes-that-an-update-can-undo).

`Servers` is the whole list. Deploy removes a server that someone added in the dashboard. A server can rename or hide its tools with `updated_tools` and `updated_prompts`. Cloudflare returns the names in another form than it takes them, so each deploy then updates the portal again. To avoid that, set them on the `AccessMcpServer`.

Deploy refuses to take over a portal that already exists, and refuses a new `McpPortalId`. It also refuses to remove `Description`, `CodeMode` or `AllowCodeMode` once they are set, because Cloudflare doesn't document what that does. When you delete a portal, its clients can't connect. Deploy asks you to approve the delete.

## Identity provider grants

The accounts of a Cloudflare Organization can share an identity provider. `access.AccessIdpFederationGrant` is **Untested**. It allows the sharing of an identity provider of this account:

```ts [infra/access.ts]
export const sharedLogin = new access.AccessIdpFederationGrant("grant:login", {
  config: { IdpId: companyLogin.outputRef("IdentityProviderId") },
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

`notation plan` finds a policy that was changed or deleted outside Notation, and the next deploy restores it. If someone added a limit that your code doesn't set, such as a session duration, deploy [refuses to remove it](#change-or-delete-a-policy).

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
| `Tags` | The names of [Access tags](#tags), which must exist. Also for `"bookmark"` |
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

`notation plan` finds a parameter that was changed outside Notation, and the next deploy restores it. If someone added a limit that your code doesn't set, deploy [refuses to remove it](#change-or-delete-an-application). Deploy doesn't manage these settings, and keeps them in an update: the OAuth server, custom pages, the application's own MFA, authentication with the Cloudflare One Client, the algorithm of the JWT, isolation in the App Launcher, and policies that belong only to the application. Deploy refuses to update an application that provisions users with SCIM.

### `AccessApplicationPolicy`

`access.AccessApplicationPolicy` (`cloudflare/access/AccessApplicationPolicy`) accepts the parameters of [`AccessPolicy`](#accesspolicy), and these:

| Parameter | Description |
| :--- | :--- |
| `AppId` | Required. The `AppId` of the application. A change replaces the policy |
| `Precedence` | Required whole number from 1. Access evaluates the lowest first, within the groups that `Decision` gives |

It outputs `PolicyId`.

### Other Access resources

Each of these classes of `access` derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and deploy refuses to move one to another account.

| Class | Parameters | Output |
| :--- | :--- | :--- |
| `AccessGroup` | `GroupName` and `Include` are required. `Exclude` and `Require` default to `[]`. `IsDefault` is optional | `GroupId` |
| `AccessTag` | `TagName` is required and immutable | |
| `AccessCertificate` | `CertificateName`, `AssociatedHostnames` and `Certificate` are required. `Certificate` is immutable | `CertificateId` |
| `AccessApplicationCa` | `AppId` is required and immutable | |
| `AccessIdentityProvider` | `IdentityProviderName`, `Type` and `Config` are required. `ClientSecret` is a credential. `SamlCertificateSetId` is the ID of a certificate set for encrypted SAML. `ScimConfig` takes `enabled`, `identity_update_behavior`, `seat_deprovision` and `user_deprovision` | `IdentityProviderId` |
| `AccessCustomPage` | `CustomPageName`, `ContractVersion`, `CustomHtml` and `Type` are required. `Type` is immutable: `"login"`, `"forbidden"`, `"identity_denied"` or `"interstitial"` | `Uid` |
| `AccessMcpServer` | `McpServerName` is required. `McpServerId`, `Hostname` and `AuthType` are required and immutable. `AuthCredentials` and `ClientSecret` are secrets. `SecureWebGateway` and `IsSharedOauthCallbackEnabled` default to `false`, and `UpdatedTools` and `UpdatedPrompts` to `[]`. `XaaMode` is `"automatic"`, `"allow_unadvertised"` or `"off"`. Prefer it to the older `AutomaticXaaEnabled`, and don't set both. `Description` is optional | |
| `AccessMcpPortal` | `McpPortalName` and `Hostname` are required. `McpPortalId` is required and immutable. `Servers` defaults to `[]`, and `SecureWebGateway` to `false`. `CodeMode` is `"off"`, `"opt_in"`, `"default_on"` or `"enforced"`. Prefer it to the older `AllowCodeMode`, and don't set both. `Description` is optional | |
| `AccessIdpFederationGrant` | `IdpId` is required and immutable | `IdpFederationGrantId` |
| `AccessUserPopulation` | `UserPopulationName` is required, at most 128 bytes in UTF-8 | `UserPopulationId` |
