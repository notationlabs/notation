# Threat Intelligence

A Cloudflare sinkhole receives malicious traffic and logs the requests, so that the traffic doesn't reach your servers. An ingress rule sends the traffic for a range of your IP addresses to a sinkhole.

> **This resource is Untested.** Notation's test account has no IP addresses of its own at Cloudflare, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`IntelSinkholeIngress`](#sinkhole-ingress) | Which of your IP addresses a sinkhole covers | **Untested** |

Notation doesn't manage the sinkhole itself. Create it in Cloudflare and copy its ID into your code.

Deploying an ingress rule requires a `CLOUDFLARE_API_TOKEN` with the **Intel Write** permission (see [Cloudflare Overview](./overview.md)).

## Sinkhole ingress

Declare a rule with `intel.IntelSinkholeIngress` from `@notation/cloudflare/resources`:

```ts [infra/sinkhole.ts]
import { intel } from "@notation/cloudflare/resources";

export const unused = new intel.IntelSinkholeIngress("sinkhole:unused-range", {
  config: {
    ZoneId: "<zone ID>",
    SinkholeId: "<sinkhole ID>",
    Cidr: "203.0.113.0/24", // ← all traffic for these addresses goes to the sinkhole
  },
});
```

- **`Cidr`** must be a range that your account owns and has brought to Cloudflare (BYOIP).
- **The zone** must be able to have Spectrum applications, and be in the same account as the sinkhole.

Deploy changes `Cidr` in place, and refuses a new `ZoneId` or `SinkholeId`. To use another sinkhole, remove the rule and deploy, then declare the new one. Cloudflare refuses to delete a sinkhole that still has ingress rules.

If a deploy stops while it creates a rule, the next deploy creates it again and prints a warning. Delete the one that Notation doesn't know about in Cloudflare. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`intel.IntelSinkholeIngress` outputs `SinkholeIngressId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Immutable ID of the zone |
| `SinkholeId` | Immutable ID of the sinkhole |
| `Cidr` | IPv4 or IPv6 range |
