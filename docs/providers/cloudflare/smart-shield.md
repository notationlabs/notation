# Smart Shield

Cloudflare Observatory loads a page of your site and measures how fast it is. A schedule repeats this test every day or every week.

> **This resource is Untested.** It only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

Deploying a schedule requires a `CLOUDFLARE_API_TOKEN` with the **Zone Settings Write** permission on the zone (see [Cloudflare Overview](./overview.md)).

## Declare a schedule

`smartShield.SmartShieldSchedule` from `@notation/cloudflare/resources` (**Untested**) manages a schedule. This one tests the shop's home page from Belgium every week:

```ts [infra/speed.ts]
import { smartShield } from "@notation/cloudflare/resources";

export const homePage = new smartShield.SmartShieldSchedule("speed:home", {
  config: {
    ZoneId: "023e105f4ecef8ad9ca31a8372d0c353",
    Url: "shop.example.com",
    Region: "europe-west1",
    Frequency: "WEEKLY",
  },
});
```

`Url` must belong to the zone. Leave out query parameters and anchors, because Cloudflare drops them. Two URLs that differ only in those are the same page, and need a single schedule.

Cloudflare's tests load your page like a visitor. If a custom rule of your firewall blocks them, they receive a `403` answer.

## Change or delete a schedule

Cloudflare can't change a schedule, so deploy refuses every change to one. Remove the schedule and deploy, then declare it again with the new values. Deploy can't notice if the live frequency differs from your code.

Deploy refuses to take over a schedule that already exists for the page and region. If a deploy stops while it creates one, the next deploy can't tell who made it and refuses too. Check it in Cloudflare, and delete it there only if it is yours.

## Reference

`smartShield.SmartShieldSchedule` (`cloudflare/smart-shield/SmartShieldSchedule`) has no output of its own. Every parameter is immutable:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Required ID of the zone |
| `Url` | Required page to test |
| `Region` | Required region that the test runs from, such as `"us-central1"` |
| `Frequency` | `"DAILY"` or `"WEEKLY"`. By default, a free plan tests every week and a paid plan every day |

Cloudflare allows 5 repeated tests on a Pro plan, 10 on Business and 15 on Enterprise.
