# Cache

Cloudflare's Smart Tiered Cache asks your server for a page from a single data center near the server, instead of from every data center. If the server runs at a cloud provider, its IP address can hide where it is. An origin cloud region tells Cloudflare the provider and the region.

> **This resource is Untested.** Notation hasn't run it against Cloudflare, so it only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

Deploying one requires a `CLOUDFLARE_API_TOKEN` with the **Zone Settings Write** permission on the zone (see [Cloudflare Overview](./overview.md)). Every plan has the feature, and a zone can have 3,500 of them. Cloudflare uses them only with Smart Tiered Cache, which Notation doesn't turn on.

## Declare an origin cloud region

Declare it with `cache.CacheOriginCloudRegion` (**Untested**) from `@notation/cloudflare/resources`. This server runs at AWS in Ireland:

```ts [infra/cache.ts]
import { cache } from "@notation/cloudflare/resources";

export const origin = new cache.CacheOriginCloudRegion("origin:shop", {
  config: {
    ZoneId: "<zone ID>",
    OriginIp: "192.0.2.10",
    Vendor: "aws",
    Region: "eu-west-1",
  },
});
```

Deploy changes `Vendor` and `Region` in place. For another address, declare another resource. Deploy deletes the resource without asking, and Cloudflare then chooses the data center without the hint.

**Deploy refuses an address that has a region already.** It reads the address first, in any spelling of an IPv6 address. If someone else adds the address between this read and the create, deploy overwrites their region. If a deploy stops while it creates the resource, the next one can refuse it too. Delete it in Cloudflare if it is yours, and deploy again.

## Reference

`cache.CacheOriginCloudRegion` (`cloudflare/cache/CacheOriginCloudRegion`) has no outputs. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Immutable ID of the zone |
| `OriginIp` | Immutable IPv4 or IPv6 address of the server |
| `Vendor` | `"aws"`, `"azure"`, `"gcp"` or `"oci"` |
| `Region` | Region of the provider, such as `"eu-west-1"` |
