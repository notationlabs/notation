# Web Analytics

Cloudflare Web Analytics measures the visits to a website and how fast its pages load. A small script on each page, the beacon, sends the measurements to Cloudflare. Notation manages the websites that Web Analytics measures, which Cloudflare calls sites.

Deploying a site requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Account Settings Write** permission on the account (see [Cloudflare Overview](./overview.md)).

Declare a site with `webAnalytics.WebAnalyticsSite` from `@notation/cloudflare/resources`. The parameters depend on whether Cloudflare proxies the website:

| Website | Set | Who adds the beacon |
| :--- | :--- | :--- |
| Not proxied by Cloudflare | `Host` | You |
| Proxied by Cloudflare | `ZoneTag` | Cloudflare, if `AutoInstall` is `true` |

## Measure a website by its hostname

This site measures a shop that another provider hosts:

```ts [infra/analytics.ts]
import { webAnalytics } from "@notation/cloudflare/resources";

export const shopAnalytics = new webAnalytics.WebAnalyticsSite("site:shop", {
  config: {
    Host: "shop.example.com", // ← lowercase, without https:// or a path
  },
});
```

The output `Snippet` is the HTML that loads the beacon. Read it with `shopAnalytics.outputRef("Snippet")`, and put it before the closing `</body>` tag of each page that you want to measure. The measurements can take a few minutes to appear in the Cloudflare dashboard.

The snippet contains the site's token, which is also the output `SiteToken`. The token is public, because every visitor's browser gets it.

Cloudflare allows 10 sites with a hostname in an account. Cloudflare Support can raise the limit.

## Measure a website in a Cloudflare zone

For a website that Cloudflare proxies, set `ZoneTag` to the ID of its zone. Cloudflare can then add the beacon to the pages itself:

```ts [infra/analytics.ts]
import { webAnalytics } from "@notation/cloudflare/resources";

export const shopAnalytics = new webAnalytics.WebAnalyticsSite("site:shop", {
  config: {
    ZoneTag: "023e105f4ecef8ad9ca31a8372d0c353",
    AutoInstall: true,
  },
});
```

Cloudflare doesn't add the beacon to a page whose `Cache-Control` header is `public, no-transform`.

**Deploy fails if the zone already has a site.** It doesn't take the site over, because destroy would later delete it. If you don't need the analytics of the existing site, delete it in the Cloudflare dashboard and deploy again.

The live test covers only sites with a `Host`. Tests against a fake API cover sites with a `ZoneTag`.

## Change a site

Deploy changes `Host` and `AutoInstall` in place, and the site keeps its `SiteTag`. It refuses these changes, because they need a new site:

- **A new `ZoneTag`**, or a change between `Host` and `ZoneTag`. Declare a second site with another resource ID, then remove the first one.
- **A new `CLOUDFLARE_ACCOUNT_ID`**. Set it back, or deploy to another stage.

Deploy sets `AutoInstall` back if someone changed it outside Notation. It doesn't notice a changed hostname or zone.

Notation doesn't manage the two other settings of a site, which turn measurement off or leave out visitors from the EU. It isn't known whether Cloudflare keeps them when deploy updates a site. **If you leave out visitors from the EU, check that setting in the dashboard after deploy changes the site.**

## Delete a site

Deploy deletes a site that you remove from your code, and [`notation destroy`](../../cli/destroy.md) deletes all of them. Both ask you to approve the loss of the site token and analytics first. A new site has another token, so also remove the old snippet from your pages.

A replace deletes the token and analytics too, so `--replace` fails unless you also pass `--override-loss-protection` (see [`notation deploy`](../../cli/deploy.md)).

## Choose what a site measures

A site of a proxied zone has a ruleset. A rule in it includes or excludes the visits to some paths.

> **This resource is Untested.** Cloudflare's Free plan doesn't allow such rules, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

This rule leaves the admin pages of a shop out of the measurements:

```ts [infra/analytics.ts]
export const withoutAdmin = new webAnalytics.WebAnalyticsRule("rule:no-admin", {
  config: {
    RulesetId: "<ruleset ID>",
    Host: "shop.example.com",
    Paths: ["/admin/*"],
    Inclusive: false, // ← leaves these paths out
    IsPaused: false,
  },
});
```

`ruleset.id` of the site in [Cloudflare's API](https://developers.cloudflare.com/api/resources/rum/) has the ruleset ID. A Pro zone can have 5 rules, a Business zone 20 and an Enterprise zone 100. A configuration rule of the zone that turns Web Analytics off wins over these rules.

Deploy changes `Host`, `Paths`, `Inclusive` and `IsPaused` in place. Deleting a rule changes what the site measures from then on, and deploy does it without asking.

## Interrupted deploys

If a deploy stops while it creates a rule, the next deploy creates it again. Delete the other one in the dashboard.

A deploy can also stop after Cloudflare creates a site and before Notation records it. What the next deploy does depends on the site:

- **With a `Host`**, it creates another site and prints a warning. Delete the site whose site tag isn't the `SiteTag` of your deployment.
- **With a `ZoneTag`**, it fails, because the zone already has a site. Check that the interrupted deploy made the site, delete it in the dashboard and deploy again.

## Reference

`webAnalytics.WebAnalyticsSite` (`cloudflare/web-analytics/WebAnalyticsSite`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. It accepts these config parameters, and needs either `Host` or `ZoneTag`:

| Parameter | Description |
| :--- | :--- |
| `Host` | The lowercase hostname of a website that Cloudflare doesn't proxy |
| `ZoneTag` | Immutable. The ID of the zone of a website that Cloudflare proxies |
| `AutoInstall` | Whether Cloudflare adds the beacon to the pages of the zone. Defaults to `false`. Needs `ZoneTag` |

It has these outputs:

| Output | Description |
| :--- | :--- |
| `SiteTag` | The site's ID |
| `SiteToken` | The public token in the snippet |
| `Snippet` | The HTML that loads the beacon |

`webAnalytics.WebAnalyticsRule` (`cloudflare/web-analytics/WebAnalyticsRule`) is **Untested**. It derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and outputs `RuleId`. Every parameter is required, because Cloudflare doesn't document how to remove one:

| Parameter | Description |
| :--- | :--- |
| `RulesetId` | Immutable. The ID of the site's ruleset |
| `Host` | The hostname that the rule applies to |
| `Paths` | The paths that the rule applies to, such as `["*"]` |
| `Inclusive` | Whether the site measures these visits |
| `IsPaused` | Whether the rule is off |
