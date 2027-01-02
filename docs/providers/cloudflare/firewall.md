# Firewall

Cloudflare can check a request before it reaches your application. Notation manages rules that block visitors by their address or their browser, the rules that limit which scripts a page can load, and where Cloudflare finds the passwords in a login request.

> **Some of these resources are Untested.** They mostly follow Cloudflare's documentation, so try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`firewall.FirewallAccountAccessRule`](#access-rules) | An IP, ASN or country rule for every zone of the account | **Untested** |
| [`firewall.FirewallUserAccessRule`](#access-rules) | The same for every zone of your Cloudflare user | **Untested** |
| [`firewall.FirewallZoneAccessRule`](#rule-for-one-zone) | The same for one zone | Tested |
| [`firewall.FirewallUserAgentRule`](#user-agent-rule) | A rule for an exact `User-Agent` header | Tested |
| [`firewall.FirewallZoneLockdown`](#zone-lockdown) | URLs that only some addresses can open | **Untested** |
| [`pageShield.PageShieldPolicy`](#page-shield-policy) | Which scripts and other resources a page can load | **Untested** |
| [`wafDetections.LeakedCredentialDetection`](#leaked-credentials) | Where a login request has its username and password | **Untested** |

Deploying these resources requires a `CLOUDFLARE_API_TOKEN` (see [Cloudflare Overview](./overview.md)) with these permissions:

| Permission | Needed for |
| :--- | :--- |
| **Account Firewall Access Rules Write** | The other access rules |
| **Firewall Services Write** on the zone | `FirewallZoneAccessRule`, user agent rules and Zone Lockdown |
| **Page Shield** or **Domain Page Shield** | Page Shield policies |
| **Zone WAF Write** | Leaked credential detection |

## Access rules

An access rule blocks, challenges or allows the requests from an address, a network or a country. This rule blocks a range that attacked a shop:

```ts [infra/firewall.ts]
import { firewall } from "@notation/cloudflare/resources";

export const scraper = new firewall.FirewallAccountAccessRule(
  "firewall:scraper",
  {
    config: {
      Configuration: { target: "ip_range", value: "203.0.113.0/24" },
      Mode: "block",
      Notes: "Scraped the price list",
    },
  },
);
```

**The rule applies to every zone of the account**, and not only to the ones in your app. `FirewallUserAccessRule` takes the same parameters, and its rule applies to every zone that the owner of the API token owns. Always deploy it with a token of the same user.

| `target` | `value` |
| :--- | :--- |
| `"ip"`, `"ip6"` | An IPv4 or IPv6 address |
| `"ip_range"` | A range with the prefix length 16 or 24 for IPv4, or 32, 48 or 64 for IPv6 |
| `"asn"` | The number of a network, such as `"AS13335"` |
| `"country"` | A two-letter code, such as `"GB"`. Blocking a country needs an Enterprise plan |

> **`Mode: "whitelist"` skips almost all security checks** for the requests that match, including your custom rules and managed rules. Use it only for addresses that you trust.

Deploy changes `Mode` and `Notes` in place. To match something else, declare a second rule, deploy, and then remove the first one:

- For a `FirewallUserAccessRule`, deploy refuses a new `Configuration`. It also doesn't notice if the live rule matches something else.
- For a `FirewallAccountAccessRule`, deploy sends a new `Configuration`, but Cloudflare's documentation isn't clear about whether that changes what the rule matches.

### Rule for one zone

`FirewallZoneAccessRule` takes the same parameters and the ID of a zone. Its rule applies only to that zone:

```ts [infra/firewall.ts]
export const shopScraper = new firewall.FirewallZoneAccessRule(
  "firewall:shop-scraper",
  {
    config: {
      ZoneId: "<zone ID>",
      Configuration: { target: "ip", value: "203.0.113.10" },
      Mode: "managed_challenge",
      Notes: "Scraped the price list",
    },
  },
);
```

Deploy changes `Mode` and `Notes` in place. **A new `Configuration` or `ZoneId` replaces the rule** with a new one. Deploy doesn't notice if the live rule matches something else. To find the rule, deploy reads the list of the zone's rules.

If you remove the rule from your code, deploy deletes it without asking, and the requests that it blocked reach the zone again.

## User agent rule

A user agent rule blocks or challenges the requests with an exact `User-Agent` header:

```ts [infra/firewall.ts]
export const oldBot = new firewall.FirewallUserAgentRule("firewall:old-bot", {
  config: {
    ZoneId: "<zone ID>",
    Configuration: { target: "ua", value: "PriceBot/1.0" },
    Mode: "managed_challenge",
    Description: "Old version of the price bot",
  },
});
```

Cloudflare compares the whole header, so `*` doesn't work as a wildcard. Always set `target` to `"ua"`. The types also accept the targets of access rules and the mode `"whitelist"`, because Cloudflare's API lists them, but Cloudflare's guide doesn't.

Deploy changes the rule in place. Set `Paused: true` to turn it off. If someone pauses the rule in the dashboard, the next deploy turns it on again.

**Deploy refuses a new `ZoneId`**, because the requests that the rule blocks could then reach the old zone. Declare a rule for the other zone as another resource. If you remove a rule from your code, or [replace](../../core/reconciliation.md#replacement) it with `--replace`, the requests that it blocked can reach the zone again.

The live test creates, changes and deletes a rule for a header that no browser sends. It doesn't send requests to see whether the rule blocks them.

## Zone Lockdown

Zone Lockdown protects URLs, so that only the addresses in the list can open them. This rule protects the admin pages of a shop:

```ts [infra/firewall.ts]
export const admin = new firewall.FirewallZoneLockdown("lockdown:admin", {
  config: {
    ZoneId: "<zone ID>",
    Urls: ["shop.example.com/admin*"],
    Configurations: [
      { target: "ip", value: "203.0.113.10" },
      { target: "ip_range", value: "198.51.100.0/24" },
    ],
    Description: "Only the office can open the admin pages",
  },
});
```

Cloudflare refuses every other address, **including yours if it isn't in the list**. A health check of the URL fails too. Zone Lockdown needs a Pro plan or higher. `FirewallZoneLockdown` is **Untested**, because the test zone has the Free plan, which only allows a rule that is paused.

Deploy changes `Urls` and `Configurations` in place. `Description`, `Paused` and `Priority` can't change, so deploy refuses a new value and doesn't notice if they differ from your code.

Cloudflare resets a parameter that an update leaves out, and Notation can't send these three. So a change of `Urls` or `Configurations` has limits:

| Rule | What deploy does |
| :--- | :--- |
| `Paused: true` in your code, or paused in the dashboard | **Refuses the change**, because Cloudflare would turn the rule on and block visitors |
| `Priority` in your code | Refuses the change, because another rule could then apply first |
| `Description` | Changes the rule, but **Cloudflare removes the description** |

If deploy refuses a change, declare a second rule with the new values, deploy, and then remove the first one. Deploy doesn't notice a priority that someone set in the dashboard, and an update removes it.

## Page Shield policy

A Page Shield policy adds a [Content Security Policy](https://developer.mozilla.org/docs/Web/HTTP/Guides/CSP) header to the pages that match an expression. The header tells the browser which scripts and other resources the page can load. Start with the action `"log"`, which reports what the policy would block:

```ts [infra/checkout.ts]
import { pageShield } from "@notation/cloudflare/resources";

export const checkout = new pageShield.PageShieldPolicy("policy:checkout", {
  config: {
    ZoneId: "<zone ID>",
    Description: "Scripts on the checkout page",
    Expression: 'http.request.uri.path eq "/checkout"',
    Value: "script-src 'self' https://js.example.com",
    Action: "log",
    Enabled: true,
  },
});
```

Cloudflare recommends at least seven days with `"log"` on a production page. Then set `Action` to `"allow"`, and **browsers block everything that isn't in `Value`**. Deploy changes each parameter except `ZoneId` in place. Policies need Cloudflare's Client-Side Security Advanced, which allows five of them.

## Leaked credentials

Cloudflare can compare the passwords in login requests with lists of stolen passwords. It knows the login forms of common applications. For your own form, a detection says where the request has the username and the password:

```ts [infra/login.ts]
import { wafDetections } from "@notation/cloudflare/resources";

export const login = new wafDetections.LeakedCredentialDetection(
  "detection:login",
  {
    config: {
      ZoneId: "<zone ID>",
      Username: 'lookup_json_string(http.request.body.raw, "user")',
      Password: 'lookup_json_string(http.request.body.raw, "secret")',
    },
  },
);
```

`Username` and `Password` are expressions that find the values. **Don't write a real username or password here.** Deploy changes both in place. If you remove `Password`, deploy clears it. Deploy doesn't notice a `Password` that someone adds outside Notation if your code has none.

Detections need an Enterprise plan. Turn on leaked credentials detection for the zone in the dashboard first, because Notation doesn't manage that setting.

## Resources that already exist

Deploy never searches for an existing resource to take over. If a deploy stops while it creates one, the next deploy creates it again and prints a warning. Cloudflare can then have two of them. Delete the one that Notation doesn't know about in the Cloudflare dashboard. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`FirewallAccountAccessRule` outputs `AccountAccessRuleId`, and `FirewallUserAccessRule` outputs `UserAccessRuleId`. Both derive their scope from your credentials. `FirewallZoneAccessRule` outputs `ZoneAccessRuleId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | `FirewallZoneAccessRule` only. Immutable ID of the zone |
| `Configuration` | `{ target, value }`. Immutable for a user rule and a zone rule |
| `Mode` | `"block"`, `"challenge"`, `"js_challenge"`, `"managed_challenge"` or `"whitelist"` |
| `Notes` | Why the rule exists |

Every other resource needs a `ZoneId`, which can't change.

`firewall.FirewallUserAgentRule` outputs `UserAgentRuleId`:

| Parameter | Description |
| :--- | :--- |
| `Configuration` | Required `{ target: "ua", value }` |
| `Mode` | Required. `"block"`, `"challenge"`, `"js_challenge"` or `"managed_challenge"` |
| `Description` | Required description of at most 1024 characters. It can't contain `<` or `>`, because Cloudflare removes tags |
| `Paused` | Whether the rule is off. Defaults to `false` |

`firewall.FirewallZoneLockdown` outputs `ZoneLockdownId`:

| Parameter | Description |
| :--- | :--- |
| `Urls` | Required list of URLs, which can contain `*` |
| `Configurations` | Required list of `{ target, value }`. The target is `"ip"` or `"ip_range"`, and a range needs the prefix length 16 or 24 |
| `Description` | Immutable. At most 1024 characters, without `<` or `>` |
| `Paused` | Immutable. Whether the rule is off |
| `Priority` | Immutable. Cloudflare checks a rule with a lower number first |

`pageShield.PageShieldPolicy` outputs `PolicyId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `Action` | `"log"`, `"allow"` or `"add_reporting_directives"` |
| `Description` | Description |
| `Enabled` | Whether the policy is on |
| `Expression` | Which requests match |
| `Value` | Directives of the header. Cloudflare doesn't support nonces |

`wafDetections.LeakedCredentialDetection` outputs `LeakedCredentialDetectionId`:

| Parameter | Description |
| :--- | :--- |
| `Username` | Required expression that finds the username |
| `Password` | Expression that finds the password |
