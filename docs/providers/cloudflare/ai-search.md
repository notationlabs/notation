# AI Search

Cloudflare AI Search indexes your documents and websites, and answers questions about them. Each index is an instance. Notation manages the namespaces that group instances, and the credentials that instances use to read their data.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`AiSearchNamespace`](#namespaces) | A group of instances and its public endpoint | |
| [`AiSearchToken`](#tokens) | A Cloudflare API token that instances use to read R2 and D1 | **Untested** |

Notation doesn't manage the instances. Create them in the Cloudflare dashboard.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **AI Search Write** permission on the account (see [Cloudflare Overview](./overview.md)). Cloudflare's guide also asks for the **AI Search Run** permission, so add it if a request is refused.

## Namespaces

Declare a namespace with `aiSearch.AiSearchNamespace` from `@notation/cloudflare/resources`:

```ts [infra/search.ts]
import { deployment } from "@notation/core";
import { aiSearch } from "@notation/cloudflare/resources";

const { stage } = deployment();

export const helpPages = new aiSearch.AiSearchNamespace("namespace:help", {
  config: {
    NamespaceName: `help-${stage}`,
    Description: "Help pages of the shop",
  },
});
```

`NamespaceName` is unique in the account. It has 1 to 28 lowercase letters, digits and hyphens, and can't start or end with a hyphen.

### Open a public endpoint

A namespace can answer queries from the internet at one endpoint. `PublicEndpointParams` has its settings:

```ts [infra/search.ts]
export const helpPages = new aiSearch.AiSearchNamespace("namespace:help", {
  config: {
    NamespaceName: `help-${stage}`,
    PublicEndpointParams: {
      enabled: true,
      default_domain_enabled: true,
      custom_domains: [],
      instances_allowed: ["<instance ID>"], // ← the instances to search
      authorized_hosts: ["https://shop.example.com"], // ← for browsers only
      rate_limit: { period_ms: 60000, requests: 60, technique: "fixed" },
    },
  },
});
```

**Anyone can query an enabled endpoint.** `authorized_hosts` limits which websites a browser can call it from, and doesn't authenticate the caller.

Write the whole object, because an update replaces it:

- **Always set `default_domain_enabled`, `custom_domains` and `instances_allowed`.** Cloudflare returns them even if you leave them out, so every deploy would find a change and update the namespace again. If that still happens, the plan names the settings to add.
- **Set `custom_domains` to `[]` to remove a domain.** Cloudflare keeps the domain if you only leave the setting out.
- **Other settings that you leave out** go back to Cloudflare's defaults.

`instances_allowed` can list 10 instances of the namespace. The endpoint answers 404 while the list is empty. The live test covers only an endpoint that is off.

### Change or delete a namespace

Deploy changes `Description` and `PublicEndpointParams` in place, and sets them back if someone changed them outside Notation. If you remove one from your code, deploy clears it. Without `PublicEndpointParams`, the namespace has no public endpoint.

Deploy refuses a new `NamespaceName` or account, because the new namespace would have another endpoint. Declare a second namespace instead, move your instances to it, then remove the first one.

Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss of the public endpoint ID before they delete a namespace. Cloudflare refuses to delete a namespace that still has instances, so the instances are never deleted with it.

### Namespaces that already exist

Deploy fails if the account already has a namespace with the name, so it never takes over another one. This includes the namespace `default`, which every account has.

Cloudflare can still return a namespace for a while after its deletion. If you create one with the same name at that moment, deploy fails with the same error. Wait and deploy again.

The same error also appears when an earlier deploy stopped while it created the namespace. Check that this deploy made it, delete it in Cloudflare and deploy again.

## Tokens

> **`AiSearchToken` is Untested.** It only follows Cloudflare's documentation. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) a token, even with `--override-loss-protection`.

An instance that reads R2 or D1 needs a Cloudflare API token with the **AI Search Index Engine** permission. Create that token in the Cloudflare dashboard, then register it. Set the environment variable `AI_SEARCH_KEY` to its value where you run deploy:

```ts [infra/search.ts]
import { sources } from "@notation/std/resources";

const searchKey = new sources.Env("ai-search-key", {
  config: { key: "AI_SEARCH_KEY" },
});

export const searchToken = new aiSearch.AiSearchToken("token:search", {
  config: {
    TokenName: "shop-search",
    CfApiId: "<ID of the API token>",
    CfApiKey: searchKey.credentials.value,
  },
});
```

The output `TokenId` is the ID of the registration. Set it as the `token_id` of an instance. Websites and uploaded files don't need one.

Deploy changes the name and the credential in place. Cloudflare never returns `CfApiKey`, so deploy doesn't notice if someone changed it outside Notation. Cloudflare doesn't say when instances start to use a new credential, so keep the old API token until they work with the new one.

Deploy asks you to approve the loss of the registration ID before it deletes a token. Cloudflare refuses the delete while an instance uses the token.

If a deploy stops while it creates a token, the next deploy creates another one and prints a warning. Delete the one whose ID isn't the `TokenId` of your deployment.

## Reference

Both classes derive `AccountId` from `CLOUDFLARE_ACCOUNT_ID`.

`aiSearch.AiSearchNamespace` (`cloudflare/ai-search/AiSearchNamespace`):

| Parameter | Description |
| :--- | :--- |
| `NamespaceName` | Required, immutable |
| `Description` | At most 256 characters |
| `PublicEndpointParams` | The settings of the [public endpoint](#open-a-public-endpoint). It also takes `search_endpoint`, `chat_completions_endpoint` and `mcp`, each with `disabled` |

`aiSearch.AiSearchToken` (`cloudflare/ai-search/AiSearchToken`) outputs `TokenId`:

| Parameter | Description |
| :--- | :--- |
| `TokenName` | Required label |
| `CfApiId` | Required ID of the API token |
| `CfApiKey` | Required value of the API token, as a credential |
| `Legacy` | Sends Cloudflare's `legacy` setting. Defaults to `true` |

An account can have 100 namespaces.
