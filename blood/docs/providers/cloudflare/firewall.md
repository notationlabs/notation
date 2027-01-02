# Firewall

Cloudflare can check a request before it reaches your application. Notation manages rules that block visitors by their address or their browser, the rules that limit which scripts a page can load, and where Cloudflare finds the passwords in a login request.

> **All resources except `firewall_user_agent_rule` are Untested.** They mostly follow Cloudflare's documentation, so try them on a stage without production traffic first. Deploy refuses any change that would replace one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Function | Manages | Status |
| :--- | :--- | :--- |
| [`firewall_account_access_rule`](#access-rules) | An IP, ASN or country rule for every zone of the account | **Untested** |
| [`firewall_user_access_rule`](#access-rules) | The same for every zone of your Cloudflare user | **Untested** |
| [`firewall_user_agent_rule`](#user-agent-rule) | A rule for an exact `User-Agent` header | Tested |
| [`firewall_zone_lockdown`](#zone-lockdown) | URLs that only some addresses can open | **Untested** |
| [`page_shield_policy`](#page-shield-policy) | Which scripts and other resources a page can load | **Untested** |
| [`leaked_credential_detection`](#leaked-credentials) | Where a login request has its username and password | **Untested** |

Deploying these resources requires a `CLOUDFLARE_API_TOKEN` (see [Cloudflare Overview](./overview.md)) with these permissions:

| Permission | Needed for |
| :--- | :--- |
| **Account Firewall Access Rules Write** | Access rules |
| **Firewall Services Write** on the zone | User agent rules and Zone Lockdown |
| **Page Shield** or **Domain Page Shield** | Page Shield policies |
| **Zone WAF Write** | Leaked credential detection |

## Access rules

An access rule blocks, challenges or allows the requests from an address, a network or a country. This rule blocks a range that attacked a shop:

```blood [infra/firewall.blood]
pub fn block_scraper() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.firewall_account_access_rule(
        id: "scraper",
        configuration: .{ target: .Some(.IpRange), value: .Some("203.0.113.0/24") },
        mode: .Block,
        notes: "Scraped the price list",
    )
}
```

**The rule applies to every zone of the account**, and not only to the ones in your app. `firewall_user_access_rule` takes the same options, and its rule applies to every zone that the owner of the API token owns. Always deploy it with a token of the same user.

| `target` | `value` |
| :--- | :--- |
| `.Ip`, `.Ip6` | An IPv4 or IPv6 address |
| `.IpRange` | A range with the prefix length 16 or 24 for IPv4, or 32, 48 or 64 for IPv6 |
| `.Asn` | The number of a network, such as `AS13335` |
| `.Country` | A two-letter code, such as `GB`. Blocking a country needs an Enterprise plan |

> **The mode `.Whitelist` skips almost all security checks** for the requests that match, including your custom rules and managed rules. Use it only for addresses that you trust.

Deploy changes `mode` and `notes` in place. To match something else, declare a second rule, deploy, and then remove the first one. Deploy refuses a new `configuration` of a user rule. For an account rule it sends the new `configuration`, but Cloudflare's documentation isn't clear about whether that changes what the rule matches.

## User agent rule

A user agent rule blocks or challenges the requests with an exact `User-Agent` header:

```blood [infra/firewall.blood]
pub fn challenge_old_bot() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.firewall_user_agent_rule(
        id: "old-bot",
        zone_id: .Id("<zone ID>"),
        configuration: .{ target: .Some(.Ua), value: .Some("PriceBot/1.0") },
        mode: .ManagedChallenge,
        description: "Old version of the price bot",
    )
}
```

Cloudflare compares the whole header, so `*` doesn't work as a wildcard. Always use the target `.Ua`, and don't use the mode `.Whitelist`. Set `paused` to turn the rule off. If someone pauses the rule in the dashboard, the next deploy turns it on again.

Deploy refuses a new `zone_id`, because the requests that the rule blocks could then reach the old zone. Declare a rule for the other zone with another `id`.

A live test creates, changes and deletes the rule from TypeScript, and the Blood version makes the same requests. No live test runs the Blood version, or sends requests to see whether the rule blocks them.

## Zone Lockdown

Zone Lockdown protects URLs, so that only the addresses in the list can open them:

```blood [infra/firewall.blood]
pub fn protect_admin() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.firewall_zone_lockdown(
        id: "admin",
        zone_id: .Id("<zone ID>"),
        urls: ["shop.example.com/admin*"],
        configurations: [
            .{ target: .Some(.Ip), value: .Some("203.0.113.10") },
            .{ target: .Some(.IpRange), value: .Some("198.51.100.0/24") },
        ],
    )
}
```

Cloudflare refuses every other address, **including yours if it isn't in the list**. Zone Lockdown needs a Pro plan or higher.

Deploy changes `urls` and `configurations` in place, and refuses a new `description`, `paused` or `priority`.

Cloudflare resets an option that an update leaves out, and Notation can't send these three. So a change of `urls` or `configurations` has limits:

| Rule | What deploy does |
| :--- | :--- |
| `paused` is true in your code, or someone paused the rule in the dashboard | **Refuses the change**, because Cloudflare would turn the rule on and block visitors |
| `priority` in your code | Refuses the change, because another rule could then apply first |
| `description` | Changes the rule, but **Cloudflare removes the description** |

If deploy refuses a change, declare a second rule with the new values, deploy, and then remove the first one. Deploy doesn't notice a priority that someone set in the dashboard, and an update removes it.

## Page Shield policy

A Page Shield policy adds a Content Security Policy header to the pages that match an expression. The header tells the browser which scripts and other resources the page can load. Start with the action `.Log`, which reports what the policy would block:

```blood [infra/checkout.blood]
pub fn protect_checkout() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.page_shield_policy(
        id: "checkout",
        zone_id: .Id("<zone ID>"),
        description: "Scripts on the checkout page",
        expression: "http.request.uri.path eq \"/checkout\"",
        value: "script-src 'self' https://js.example.com",
        action: .Log,
        enabled: true,
    )
}
```

Cloudflare recommends at least seven days with `.Log` on a production page. With `.Allow`, **browsers block everything that isn't in `value`**. Policies need Cloudflare's Client-Side Security Advanced.

## Leaked credentials

Cloudflare can compare the passwords in login requests with lists of stolen passwords. A detection says where the request of your own login form has the username and the password:

```blood [infra/login.blood]
pub fn detect_login() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.leaked_credential_detection(
        id: "login",
        zone_id: .Id("<zone ID>"),
        username: "lookup_json_string(http.request.body.raw, \"user\")",
        password: .Some("lookup_json_string(http.request.body.raw, \"secret\")"),
    )
}
```

`username` and `password` are expressions that find the values. **Don't write a real username or password here.** Detections need an Enterprise plan. Turn on leaked credentials detection for the zone in the dashboard first.

## Resources that already exist

Deploy never takes over an existing resource. If a deploy stops while it creates one, check the Cloudflare dashboard for a copy that Notation doesn't know about. See [Recovery](../../core/recovery.md).

## Reference

Each function takes an `id`, which is the resource ID in state, of 1 to 64 bytes. `zone_id` can't change.

| Function | Options | ID |
| :--- | :--- | :--- |
| `firewall_account_access_rule` | `configuration`, `mode`, `notes` | `account_access_rule_id()` |
| `firewall_user_access_rule` | `configuration` (immutable), `mode`, `notes` | `user_access_rule_id()` |
| `firewall_user_agent_rule` | `zone_id`, `configuration`, `mode`, `description`, `paused` (optional) | `user_agent_rule_id()` |
| `firewall_zone_lockdown` | `zone_id`, `urls`, `configurations`, and the optional, immutable `description`, `paused` and `priority` | `zone_lockdown_id()` |
| `page_shield_policy` | `zone_id`, `action`, `description`, `enabled`, `expression`, `value` | `policy_id()` |
| `leaked_credential_detection` | `zone_id`, `username`, `password` (optional) | `leaked_credential_detection_id()` |

The `description` of a user agent rule or a lockdown has at most 1024 characters. It can't contain `<` or `>`, because Cloudflare removes tags.
