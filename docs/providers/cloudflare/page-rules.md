# Page Rules

A Cloudflare Page Rule redirects the requests to a URL, or changes Cloudflare's settings for them. Cloudflare's newer [Rules](https://developers.cloudflare.com/rules/) win if both set the same thing.

> **This resource is Untested.** The live tests use a token of an account, which Cloudflare refuses for Page Rules, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) a rule, even with `--override-loss-protection`. You can still change a rule in place or destroy it.

Deploying a rule requires a `CLOUDFLARE_API_TOKEN` with the **Page Rules Write** permission on the zone (see [Cloudflare Overview](./overview.md)). **Use a token that belongs to a user**, because Cloudflare doesn't support tokens of an account for Page Rules.

## Declare a rule

Declare a rule with `pageRules.PageRule` (**Untested**) from `@notation/cloudflare/resources`. This rule redirects the old address of a blog:

```ts [infra/redirects.ts]
import { pageRules } from "@notation/cloudflare/resources";

export const oldBlog = new pageRules.PageRule("page-rule:old-blog", {
  config: {
    ZoneId: "<zone ID>",
    Targets: [
      {
        target: "url",
        constraint: { operator: "matches", value: "www.example.com/blog/*" },
      },
    ],
    Actions: [
      {
        id: "forwarding_url",
        value: { url: "https://blog.example.com/$1", status_code: 301 },
      },
    ],
    Status: "active", // ← without it, Cloudflare creates a disabled rule
  },
});
```

`$1` is the part of the URL that the first `*` matches. The hostname needs a proxied [DNS record](./dns.md), even if it has no server.

A rule can either redirect or change settings, and not both. Only the matching rule with the highest `Priority` applies to a request.

Write a path in the URL pattern, such as `example.com/` instead of `example.com`. Cloudflare's dashboard adds the slash, and if its API does the same, every deploy would change the rule again.

## Change or delete a rule

Deploy changes `Targets`, `Actions`, `Priority` and `Status` in place, and sets them back if someone changed them outside Notation. If you remove `Priority` or `Status` from your code, they go back to their defaults. Deploy refuses a new `ZoneId`.

Deploy deletes a rule without asking, because you can create it again from your code.

Deploy never searches for an existing rule to take over. If a deploy stops while it creates one, the next deploy creates it again and prints a warning. Cloudflare can then have two of them. Delete the one that Notation doesn't know about in the Cloudflare dashboard. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`pageRules.PageRule` outputs `PageRuleId`:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Required, immutable ID of the zone |
| `Targets` | Required list with the URL pattern, as in the example |
| `Actions` | Required list of `{ id, value }`. Leave out `value` for `always_use_https` and the `disable_*` actions |
| `Priority` | A rule with a larger number wins. Defaults to `1` |
| `Status` | `"active"` or `"disabled"`. Defaults to `"disabled"` |

The type of `id` lists the actions, and [Cloudflare's settings table](https://developers.cloudflare.com/rules/page-rules/reference/settings/) explains them and says which plans have them. Notation doesn't check the `value` of an action. Cloudflare refuses a wrong one during the deploy.

A Free zone can have 3 rules, a Pro zone 20, a Business zone 50 and an Enterprise zone 125.
