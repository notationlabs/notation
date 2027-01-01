# Page Rules

A Cloudflare Page Rule redirects the requests to a URL, or changes Cloudflare's settings for them. Cloudflare's newer [Rules](https://developers.cloudflare.com/rules/) win if both set the same thing.

> **This resource is Untested.** Notation hasn't run it against Cloudflare. It only follows Cloudflare's documentation, so try it on a stage without production traffic first. Deploy refuses any change that would replace it, even with `--override-loss-protection`. You can still change it in place or destroy it.

Deploying a rule requires a `CLOUDFLARE_API_TOKEN` with the **Page Rules Write** permission on the zone (see [Cloudflare Overview](./overview.md)). **Use a token that belongs to a user**, because Cloudflare doesn't support tokens of an account for Page Rules.

## Declare a rule

Call `notation.cloudflare.page_rule` (**Untested**) inside an infrastructure function that `needs { notation.cloudflare.Infra }`. This rule redirects the old address of a blog:

```blood [infra/redirects.blood]
@derive(std.Json)
struct Redirect {
    url: str
    status_code: i64
}

pub fn redirect_blog() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.page_rule(
        id: "old-blog",
        zone_id: .Id("<zone ID>"),
        targets: [.{
            target: .Url,
            constraint: .{ operator: .Matches, value: "www.example.com/blog/*" },
        }],
        actions: [.{
            id: .Some(.ForwardingUrl),
            value: .Some(notation.value(Redirect {
                url: "https://blog.example.com/$$1",
                status_code: 301,
            })),
        }],
        status: .Some(.Active),
    )
}
```

Without `status`, Cloudflare creates a disabled rule. `$1` is the part of the URL that the first `*` matches. The hostname needs a proxied [DNS record](./dns.md), even if it has no server.

A rule can either redirect or change settings, and not both. Only the matching rule with the highest `priority` applies to a request. Write a path in the URL pattern, such as `example.com/` instead of `example.com`, because Cloudflare might add the slash itself.

## Change or delete a rule

Deploy changes the rule in place, and sets it back if someone changed it outside Notation. It refuses a new `zone_id`. Deploy deletes a rule without asking, because you can create it again from your code.

Deploy never takes over an existing rule. If a deploy stops while it creates one, check the Cloudflare dashboard for a copy that Notation doesn't know about. See [Recovery](../../core/recovery.md).

## Reference

`page_rule(options: PageRuleOptions) -> PageRule` declares `cloudflare/page-rules/PageRule`. `page_rule_id()` returns its ID.

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state, of 1 to 64 bytes |
| `zone_id` | Required, immutable ID of the zone |
| `targets` | Required list with the URL pattern, as in the example |
| `actions` | Required list. Leave out `value` for `.AlwaysUseHttps` and the `.Disable…` actions |
| `priority` | A rule with a larger number wins. Defaults to `1` |
| `status` | `.Active` or `.Disabled`. Defaults to `.Disabled` |

[Cloudflare's settings table](https://developers.cloudflare.com/rules/page-rules/reference/settings/) explains the actions and says which plans have them. Notation doesn't check the `value` of an action.
