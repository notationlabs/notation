# Lists

A Cloudflare list is a named collection of IP addresses, hostnames, ASNs (the numbers of networks) or redirects. The rules of your account refer to the list by its name. When the items of the list change, the rules use the new items without an update.

**Notation manages the list, but not its items.** Deploy creates an empty list, and never changes the items that you add.

Deploying a list requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Account Filter Lists Edit** permission on the account (see [Cloudflare Overview](./overview.md)).

## Declare a list

Declare a list with `lists.RulesList` from `@notation/cloudflare/resources`. This list is for the IP addresses of the shop's offices:

```ts [infra/offices.ts]
import { deployment } from "@notation/core";
import { lists } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const offices = new lists.RulesList("list:offices", {
  config: {
    ListName: `${app}_${stage}_offices`.replaceAll("-", "_"), // ← no hyphens
    Kind: "ip",
    Description: "Addresses of the shop's offices",
  },
});
```

`ListName` must be unique in the account. It can contain lowercase letters, digits and underscores.

`Kind` says what the items are:

| `Kind` | Items | Plan |
| :--- | :--- | :--- |
| `"ip"` | IP addresses and ranges | All |
| `"redirect"` | Redirects from one URL to another, which make a Bulk Redirect List | All |
| `"hostname"` | Hostnames | Enterprise |
| `"asn"` | ASNs | Enterprise |

After the deploy, add the addresses in the Cloudflare dashboard. An expression in a custom rule can then use the list. For the app `shop` and the stage `prod`, this expression matches visitors from an office:

```txt
ip.src in $shop_prod_offices
```

## Change a list

Deploy changes the `Description` in place, and also sets it back if someone changed it outside Notation.

- **A new `ListName` or `Kind`** needs a new list, so deploy refuses it. The new list would be empty, and your rules would still have the old name. Declare a second list instead, copy the items to it and change your rules. Then remove the first list.
- **A change to `CLOUDFLARE_ACCOUNT_ID`** always fails, because a list can't move to another account. Set it back, or deploy to another stage.

## Delete a list

**When you delete a list, you lose its items.** Deploy deletes a list that you remove from your code, and [`notation destroy`](../../cli/destroy.md) deletes all of them. Both ask you to approve the loss first.

Cloudflare refuses to delete a list while a rule refers to it, even if the rule is disabled. Remove the list from your rules first.

A replace also deletes the items, so `--replace` fails unless you also pass `--override-loss-protection` (see [`notation deploy`](../../cli/deploy.md)).

If someone deletes a list outside Notation, the next deploy creates an empty one. Add the items again.

## Lists that already exist

Deploy never takes over an existing list. The create fails if the account already has a list with the name.

The same error appears when an earlier deploy stopped while it created the list. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`lists.RulesList` (`cloudflare/lists/RulesList`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `ListName` | Required, immutable name of 1 to 50 characters (`[a-z0-9_]`), unique in the account |
| `Kind` | Required, immutable. `"ip"`, `"redirect"`, `"hostname"` or `"asn"` |
| `Description` | Required summary of at most 500 characters |

The output `ListId` is the ID that Cloudflare gives the list.

The number of lists in an account depends on its highest plan. Custom lists are the lists of every kind except `"redirect"`:

| Plan | Custom lists | Bulk Redirect Lists |
| :--- | :--- | :--- |
| Free | 1 | 5 |
| Pro or Business | 10 | 5 |
| Enterprise | 1,000, of which 40 with hostnames and 40 with ASNs | 25 |

Each stage needs its own list, so a Free account has room for only one stage with a custom list.
