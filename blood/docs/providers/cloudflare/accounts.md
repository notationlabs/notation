# Accounts

These functions declare OAuth clients that act for Cloudflare users, the resource groups that permission policies apply to, and user groups.

These resources are **Untested**. They only follow Cloudflare's documentation, so try them on a stage without production traffic first. Plan and deploy refuse any change that would replace one of them. To make such a change, remove the resource from your code and deploy, then declare it again.

Deploying them requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` (see [Cloudflare Overview](./overview.md)) with these permissions on the account:

| Function | Permission | Status |
| :--- | :--- | :--- |
| `account_oauth_client` | **OAuth Client Write** | **Untested** |
| `account_resource_group` | **Account Settings Write** | **Untested** |
| `account_user_group` | **Account Settings Write** | **Untested** |

## Declare an OAuth client

Call `notation.cloudflare.account_oauth_client` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/account.blood]
pub fn declare_account() needs { notation.cloudflare.Infra } {
    let dashboard = notation.cloudflare.account_oauth_client(
        id: "dashboard",
        client_name: "shop--${notation.Infra.stage()}--dashboard",
        grant_types: [.AuthorizationCode],
        response_types: [.Code],
        redirect_uris: ["https://shop.example.com/callback"],
        scopes: ["<scope ID>"],
        token_endpoint_auth_method: .None,
        client_uri: "https://shop.example.com",
        logo_uri: "https://shop.example.com/logo.png",
        policy_uri: "https://shop.example.com/privacy",
        tos_uri: "https://shop.example.com/terms",
    )
}
```

`dashboard.client_id()` is an [output](../../core/outputs-and-contributions.md) with the client ID. Cloudflare's API lists the scope IDs at `GET /oauth/scopes`.

**Notation doesn't save or output the client secret.** If your client uses `.ClientSecretBasic` or `.ClientSecretPost`, rotate the secret in Cloudflare after the first deploy and store the new one yourself.

Deploy changes every option in place. Cloudflare can add `openid` and `offline_access` to the scopes, or remove them. If a deploy updates the scopes each time, change `scopes` to the list that Cloudflare shows.

A new client is private. Making it public is permanent, and you do it in Cloudflare. When you delete a client, you lose its ID and secrets, so deploy asks you to approve it.

## Declare a resource group

A resource group says which resources a permission policy applies to. This group has a single zone:

```blood [infra/account.blood]
let shop_zone = notation.cloudflare.account_resource_group(
    id: "shop-zone",
    name: "shop--prod--zone",
    scope: .{
        key: "com.cloudflare.api.account.<account ID>",
        objects: [.{ key: "com.cloudflare.api.account.zone.<zone ID>" }],
    },
)
```

`shop_zone.resource_group_id()` is the ID that permission policies use. Deploy changes the name and the scope in place, and asks you to approve a delete. A wider scope gives more access to everyone with a policy that uses the group.

## Declare a user group

The members of a user group share its permissions:

```blood [infra/account.blood]
let support = notation.cloudflare.account_user_group(
    id: "support",
    name: "shop--prod--support",
)
```

`support.user_group_id()` is the ID of the group. **Notation manages neither its permission policies nor its members**, so add both in Cloudflare. Check the policies after you rename the group, because Cloudflare doesn't document whether an update that leaves them out keeps them. When you delete a group, its members lose its permissions, so deploy asks you to approve it.

## Reference

| Option of `account_oauth_client` | Description |
| :--- | :--- |
| `id` | Required resource ID in state |
| `client_name` | Required name |
| `grant_types` | Required list. Must have `.AuthorizationCode`, and can have `.RefreshToken` |
| `response_types` | Required list. Use `[.Code]`. Cloudflare documents only the authorization code flow |
| `redirect_uris` | Required list of URLs |
| `scopes` | Required list of at least one scope ID |
| `token_endpoint_auth_method` | Required. `.None`, `.ClientSecretBasic` or `.ClientSecretPost` |
| `client_uri`, `logo_uri`, `policy_uri`, `tos_uri` | Required URLs |
| `optional_scopes`, `allowed_cors_origins`, `post_logout_redirect_uris` | Optional lists |

| Option of `account_resource_group` | Description |
| :--- | :--- |
| `id` | Required resource ID in state |
| `name` | Required name |
| `scope` | Required `key`, and `objects`, a list of at least one `key` |

| Option of `account_user_group` | Description |
| :--- | :--- |
| `id` | Required resource ID in state |
| `name` | Required name |
