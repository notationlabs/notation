# Threat Intelligence

A Cloudflare sinkhole receives malicious traffic and logs the requests, so that the traffic doesn't reach your servers. An ingress rule sends the traffic for a range of your IP addresses to a sinkhole.

> **This resource is Untested.** Notation's test account has no IP addresses of its own at Cloudflare, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it. You can still change it in place or destroy it.

| Function | Manages | Status |
| :--- | :--- | :--- |
| [`intel_sinkhole_ingress`](#sinkhole-ingress) | Which of your IP addresses a sinkhole covers | **Untested** |

Notation doesn't manage the sinkhole itself. Create it in Cloudflare and copy its ID into your code.

Deploying an ingress rule requires a `CLOUDFLARE_API_TOKEN` with the **Intel Write** permission (see [Cloudflare Overview](./overview.md)).

## Sinkhole ingress

Call `notation.cloudflare.intel_sinkhole_ingress` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/sinkhole.blood]
pub fn declare_sinkhole() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.intel_sinkhole_ingress(
        id: "unused-range",
        zone_id: .Id("<zone ID>"),
        sinkhole_id: .Id("<sinkhole ID>"),
        cidr: "203.0.113.0/24", // ← all traffic for these addresses goes to the sinkhole
    )
}
```

- **`cidr`** must be a range that your account owns and has brought to Cloudflare (BYOIP).
- **The zone** must be able to have Spectrum applications, and be in the same account as the sinkhole.

Deploy changes `cidr` in place, and refuses a new `zone_id` or `sinkhole_id`. To use another sinkhole, remove the rule and deploy, then declare the new one. Cloudflare refuses to delete a sinkhole that still has ingress rules.

If a deploy stops while it creates a rule, the next deploy creates it again and prints a warning. Delete the one that Notation doesn't know about in Cloudflare. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`intel_sinkhole_ingress(options: IntelSinkholeIngressOptions) -> IntelSinkholeIngress` declares `cloudflare/intel/IntelSinkholeIngress`. `sinkhole_ingress_id()` returns its ID. Every option is required:

| Option | Description |
| :--- | :--- |
| `id` | Resource ID in state, of 1 to 64 bytes |
| `zone_id` | Immutable `notation.Reference` to the zone |
| `sinkhole_id` | Immutable `notation.Reference` to the sinkhole |
| `cidr` | IPv4 or IPv6 range |
