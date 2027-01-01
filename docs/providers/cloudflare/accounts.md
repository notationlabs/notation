# Accounts

These resources manage who and what can use a Cloudflare account: OAuth clients that act for your users, and the groups that permission policies refer to.

> **These resources are Untested.** They only follow Cloudflare's documentation, so try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. To make such a change, remove the resource from your code and deploy, then declare it again.

Deploying them requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` (see [Cloudflare Overview](./overview.md)) with these permissions on the account:

| Class | Manages | Permission | Status |
| :--- | :--- | :--- | :--- |
| [`AccountOauthClient`](#oauth-clients) | An application that acts for Cloudflare users | **OAuth Client Write** | **Untested** |
| [`AccountResourceGroup`](#resource-groups) | The resources that a permission policy applies to | **Account Settings Write** | **Untested** |
| [`AccountUserGroupMember`](#user-group-members) | A member of a user group | **Account Settings Write** | **Untested** |

A token with Account Settings Write can change who has access to your account, so keep it out of other projects.

## OAuth clients

An OAuth client lets your application use Cloudflare for a user, after the user agrees. Declare one with `accounts.AccountOauthClient` from `@notation/cloudflare/resources`:

```ts [infra/account.ts]
import { deployment } from "@notation/core";
import { accounts } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const dashboard = new accounts.AccountOauthClient("oauth:dashboard", {
  config: {
    ClientName: `${app}--${stage}--dashboard`,
    GrantTypes: ["authorization_code"],
    ResponseTypes: ["code"],
    RedirectUris: ["https://shop.example.com/callback"],
    Scopes: ["<scope ID>"],
    TokenEndpointAuthMethod: "none",
    ClientUri: "https://shop.example.com",
    LogoUri: "https://shop.example.com/logo.png",
    PolicyUri: "https://shop.example.com/privacy",
    TosUri: "https://shop.example.com/terms",
  },
});
```

[Cloudflare's API](https://developers.cloudflare.com/api/) lists the scope IDs at `GET /oauth/scopes`. With `TokenEndpointAuthMethod: "none"`, the client has no secret and must use PKCE with `S256`.

**Notation doesn't save or output the client secret.** Cloudflare shows a secret only when it makes one. If your client uses `"client_secret_basic"` or `"client_secret_post"`, rotate the secret in Cloudflare after the first deploy and store the new one yourself.

Deploy changes every parameter in place. Cloudflare can add `openid` and `offline_access` to the scopes, or remove them, to fit the grant and response types. If a deploy updates the scopes each time, change `Scopes` to the list that Cloudflare shows.

The four URLs are required, because Cloudflare doesn't document how to remove one from a client.

A new client is private, so only members of your account can use it. Making it public is permanent, and Notation has no parameter for it. Do that in Cloudflare. An update by Notation keeps the client public.

**When you delete a client, you lose its ID and its secrets**, and the application that uses them stops working. Deploy asks you to approve the delete.

## Resource groups

A resource group says which resources a permission policy applies to. This group has a single zone:

```ts [infra/account.ts]
export const shopZone = new accounts.AccountResourceGroup("group:shop-zone", {
  config: {
    ResourceGroupName: `${app}--${stage}--shop-zone`,
    Scope: {
      key: "com.cloudflare.api.account.<account ID>",
      objects: [{ key: "com.cloudflare.api.account.zone.<zone ID>" }],
    },
  },
});
```

Deploy changes the name and the scope in place. **A wider scope gives more access to everyone with a policy that uses the group**, so check it in the plan.

Permission policies use the ID of the group, so deploy asks you to approve a delete. Cloudflare doesn't document what happens to a policy when its resource group is deleted. Remove the group from your policies first.

## User group members

`accounts.AccountUserGroupMember` adds an existing member of the account to a user group. The member then also has the permissions of the group:

```ts [infra/account.ts]
export const adaInSupport = new accounts.AccountUserGroupMember("member:ada", {
  config: {
    UserGroupId: "<user group ID>",
    MemberId: "<account member ID>",
  },
});
```

Notation manages neither user groups nor members of the account, so create both in Cloudflare. If an identity provider fills the group through SCIM, change its members there.

Deploy refuses to take over a membership that already exists. Removing the resource from your code removes the member from the group, but not from the account. Deploy doesn't ask you to approve this, because you can add the member again.

## Reference

Each class of `accounts` derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and deploy refuses to move one to another account.

`AccountOauthClient` (`cloudflare/accounts/AccountOauthClient`) outputs `ClientId` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `ClientName` | Required name |
| `GrantTypes` | Required. Must have `"authorization_code"`, and can have `"refresh_token"` |
| `ResponseTypes` | Required. Use `["code"]`. Cloudflare documents only the authorization code flow |
| `RedirectUris` | Required list of URLs |
| `Scopes` | Required list of at least one scope ID |
| `TokenEndpointAuthMethod` | Required. `"none"`, `"client_secret_basic"` or `"client_secret_post"` |
| `ClientUri`, `LogoUri`, `PolicyUri`, `TosUri` | Required URLs of the home page, the logo, the privacy policy and the terms of service |
| `OptionalScopes` | Scopes that a user can decline. Each must also be in `Scopes` |
| `AllowedCorsOrigins` | List of origins that can call the client from a browser |
| `PostLogoutRedirectUris` | List of URLs to return to after a logout |

`AccountResourceGroup` (`cloudflare/accounts/AccountResourceGroup`) outputs `ResourceGroupId`. Both parameters are required:

| Parameter | Description |
| :--- | :--- |
| `ResourceGroupName` | Name |
| `Scope` | `{ key, objects }`. `objects` is a list of at least one `{ key }` |

`AccountUserGroupMember` (`cloudflare/accounts/AccountUserGroupMember`) requires `UserGroupId` and `MemberId`. Both are immutable.
