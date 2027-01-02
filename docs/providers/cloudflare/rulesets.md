# Rulesets

A ruleset is an ordered list of rules for the requests of a zone. A rule can block a request, redirect it, or change its headers, its cache settings or its origin. Each ruleset belongs to a phase, which says when Cloudflare runs it.

| Class | Manages |
| :--- | :--- |
| [`ZoneRuleset`](#rules-of-a-zone) | The rules of one zone |
| [`AccountRuleset`](#rules-of-an-account) (**Untested**) | Rules for the zones of an account |

Deploying them requires a `CLOUDFLARE_API_TOKEN` with the permission of the phase (see [Cloudflare Overview](./overview.md)). For example, custom firewall rules need **Zone WAF Write**, cache rules need **Cache Settings Write** and redirects need **Dynamic URL Redirects Write**.

## Rules of a zone

`rulesets.ZoneRuleset` from `@notation/cloudflare/resources` manages all rules of a zone in one phase. This one protects the admin pages of a shop:

```ts [infra/firewall.ts]
import { rulesets } from "@notation/cloudflare/resources";

const ZoneId = "023e105f4ecef8ad9ca31a8372d0c353";

export const firewall = new rulesets.ZoneRuleset("rules:firewall", {
  config: {
    ZoneId,
    RulesetName: "default",
    Kind: "zone",
    Phase: "http_request_firewall_custom",
    Rules: [
      {
        ref: "admin-only-office",
        description: "Only the office can open the admin pages",
        action: "block",
        expression:
          '(starts_with(http.request.uri.path, "/admin") and ip.src ne 192.0.2.1)',
      },
      {
        ref: "challenge-login",
        action: "managed_challenge",
        expression: '(http.request.uri.path eq "/login")',
      },
    ],
  },
});
```

Cloudflare runs the rules in the order of the list. `expression` says which requests match, in Cloudflare's [Rules language](https://developers.cloudflare.com/ruleset-engine/rules-language/). `action_parameters` has the settings of an action, with the names of [Cloudflare's API](https://developers.cloudflare.com/api/resources/rulesets/).

`ref` is a name that you choose, and it must be unique in the ruleset. Keep it when you change a rule, because deploy uses it to tell your rules from those of someone else.

Write an expression as the dashboard shows it. If Cloudflare saves it in another form, every deploy updates the rules.

### Rules that someone else made

**A zone has one ruleset for each phase, so keep all rules of a phase in your code.** Deploy never removes a rule that it didn't make:

- **Create** fails if the phase has rules already. Move them to your code, delete them in the dashboard, and deploy again. The rules don't apply in between. If a deploy stops while it creates the ruleset, the next one refuses it too. Don't add rules in the dashboard during the first deploy, which could replace them.
- **Update** fails if someone added a rule, or a setting such as `ratelimit` to one of your rules. The error names it. Add it to your code, or remove it in the dashboard. This includes a setting that is `false`. For example, if someone turned off a rule and your code has no `enabled`, add `enabled: false` to keep it off, or `enabled: true` to turn it on again. Deploy overwrites a change to a setting that your code has. If that setting is a list, such as `overrides.rules`, deploy also removes the entries that someone added to it.
- **Delete** and [`notation destroy`](../../cli/destroy.md) fail if someone added a rule.

An update keeps a description or the `logging` that someone added, and settings that Notation doesn't know. Plan doesn't show these.

When you remove the ruleset from your code, deploy deletes it, and its rules no longer protect the zone.

### Secrets

> **Notation saves `Rules` in its state as plain text.** Don't write a secret, such as an API key, in an expression or in any other part of a rule.

Deploy refuses a fixed `value` for a header in the phase `http_request_late_transform`, which changes the requests to your origin. Such a header is often a secret that the origin checks. If yours isn't a secret, write it as an expression:

```ts
action_parameters: {
  headers: { "X-Source": { operation: "set", expression: '"cloudflare"' } },
},
```

To send a secret header, make the rule outside Notation, and keep the other rules of the phase there too. Plan hides a value that someone set in the dashboard, and the expression of a rule that isn't in your code.

### Custom rulesets

A ruleset with `Kind: "custom"` is a group of rules. It does nothing until a rule with the action `execute` runs it:

```ts [infra/firewall.ts]
export const apiRules = new rulesets.ZoneRuleset("rules:api", {
  config: {
    ZoneId,
    RulesetName: "API",
    Kind: "custom",
    Phase: "http_request_firewall_custom",
    Rules: [
      {
        ref: "no-scripts",
        action: "block",
        expression: '(http.user_agent contains "python")',
      },
    ],
  },
});
```

Add this rule to the `Rules` of the `zone` ruleset:

```ts
{
  ref: "run-api-rules",
  action: "execute",
  expression: '(starts_with(http.request.uri.path, "/api/"))',
  action_parameters: { id: apiRules.outputRef("RulesetId") },
},
```

A zone of the Free plan can have one custom ruleset, and a Pro zone two. If a deploy stops while it creates one, the next deploy creates another. Delete the first one in the dashboard.

## Rules of an account

> **`AccountRuleset` is Untested.** It only follows Cloudflare's documentation. Try it on an account without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`.

`rulesets.AccountRuleset` (**Untested**) works as `ZoneRuleset` does, for the account in `CLOUDFLARE_ACCOUNT_ID`. Its `Kind` is `"root"` instead of `"zone"`. Most phases need an Enterprise plan. The token needs the permission of the phase for the account, such as **Account WAF Write**.

## Reference

`rulesets.ZoneRuleset` (`cloudflare/rulesets/ZoneRuleset`) and `rulesets.AccountRuleset` (`cloudflare/rulesets/AccountRuleset`) have the output `RulesetId` and these parameters:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Required ID of the zone. Only for `ZoneRuleset`. Immutable |
| `RulesetName` | Required name. Immutable |
| `Kind` | Required. `"zone"` or `"custom"`, and `"root"` or `"custom"` for an account. Immutable |
| `Phase` | Required phase, such as `"http_request_cache_settings"`. `"http_request_sbfm"` isn't available. Immutable |
| `Rules` | Required list with at least one rule |
| `Description` | What the ruleset is for |

Deploy refuses to change an immutable parameter, because the rules wouldn't apply until the new ruleset exists. Declare a second ruleset, and then remove the first one.

A rule has these members:

| Member | Description |
| :--- | :--- |
| `ref` | Required name of the rule |
| `action` | Required action, such as `"block"`, `"redirect"` or `"set_cache_settings"` |
| `expression` | Required condition |
| `action_parameters` | The settings of the action |
| `description` | What the rule is for |
| `enabled` | `false` turns the rule off |
| `logging` | `{ enabled }`, whether Cloudflare logs a match |
| `ratelimit` | The limit of a rule in the phase `http_ratelimit` |
| `exposed_credential_check` | The expressions that find the username and the password of a login |
