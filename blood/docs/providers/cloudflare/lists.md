# Lists

A Cloudflare list is a named collection of IP addresses, hostnames, ASNs (the numbers of networks) or redirects. The rules of your account refer to the list by its name. When the items of the list change, the rules use the new items without an update.

**Notation manages the list, but not its items.** Deploy creates an empty list, and never changes the items that you add.

Deploying a list requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Account Filter Lists Edit** permission on the account (see [Cloudflare Overview](./overview.md)).

## Declare a list

Call `notation.cloudflare.rules_list` inside an infrastructure function that `needs { notation.cloudflare.Infra }`. This list is for the IP addresses of the shop's offices:

```blood [infra/offices.blood]
pub fn declare_offices() needs { notation.cloudflare.Infra } {
    let offices = notation.cloudflare.rules_list(
        id: "offices",
        name: "shop_${notation.Infra.stage()}_offices",
        kind: .Ip,
        description: "Addresses of the shop's offices",
    )
}
```

`name` must be unique in the account. It can contain lowercase letters, digits and underscores, so a stage with a hyphen doesn't work here. `offices.list_id()` is an [output](../../core/outputs-and-contributions.md) with the ID that Cloudflare gives the list.

`kind` says what the items are. Lists with `.Ip` and `.Redirect` items work on every plan. Lists with `.Hostname` and `.Asn` items need Enterprise. A list with `.Redirect` items is a Bulk Redirect List.

After the deploy, add the addresses in the Cloudflare dashboard. An expression in a custom rule can then use the list. For the stage `prod`, this expression matches visitors from an office:

```txt
ip.src in $shop_prod_offices
```

## Change or delete a list

Deploy changes the `description` in place, and also sets it back if someone changed it outside Notation.

- **A new `name` or `kind`** needs a new list, so deploy refuses it. The new list would be empty, and your rules would still have the old name. Declare a second list instead, copy the items to it and change your rules. Then remove the first list.
- **A delete** loses the items, so deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve it. Cloudflare refuses to delete a list while a rule refers to it, even if the rule is disabled.

If someone deletes a list outside Notation, the next deploy creates an empty one. Add the items again.

## Lists that already exist

Deploy never takes over an existing list. The create fails if the account already has a list with the name. The same error appears when an earlier deploy stopped while it created the list. See [Recovery](../../core/recovery.md).

## Reference

`rules_list(options: RulesListOptions) -> RulesList` declares `cloudflare/lists/RulesList`. `list_id()` returns its ID. The function derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and deploy refuses to move a list to another account.

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state, of 1 to 64 bytes |
| `name` | Required, immutable name of 1 to 50 characters (`[a-z0-9_]`), unique in the account |
| `kind` | Required, immutable. `.Ip`, `.Redirect`, `.Hostname` or `.Asn` |
| `description` | Required summary of at most 500 characters |

An account on the Free plan can have 1 custom list, which is a list of any kind except `.Redirect`, and 5 Bulk Redirect Lists.
