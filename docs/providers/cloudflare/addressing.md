# Addressing

Addressing decides where Cloudflare handles the traffic of a hostname, and which Cloudflare service gets the traffic for your own IP addresses.

> **These resources are Untested.** Notation's test account doesn't have these products, so the resources only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`AddressingRegionalHostname`](#regional-hostname) | The region that handles the traffic of a hostname | **Untested** |
| [`AddressingServiceBinding`](#service-binding) | The Cloudflare service that gets the traffic for a range of your addresses | **Untested** |

Deploying these resources requires a `CLOUDFLARE_API_TOKEN` (see [Cloudflare Overview](./overview.md)) with these permissions:

| Permission | Needed for |
| :--- | :--- |
| **DNS Write** on the zone | Regional hostnames |
| **IP Prefixes: Write** on the account | Service bindings, which also need `CLOUDFLARE_ACCOUNT_ID` |

## Regional hostname

Cloudflare normally decrypts HTTPS traffic in the data center that is closest to the visitor. A regional hostname limits this to the data centers of one region. Cloudflare must turn the feature on for your account first. Declare one with `addressing.AddressingRegionalHostname` from `@notation/cloudflare/resources`:

```ts [infra/regions.ts]
import { addressing } from "@notation/cloudflare/resources";

export const shopRegion = new addressing.AddressingRegionalHostname(
  "region:shop",
  {
    config: {
      ZoneId: "023e105f4ecef8ad9ca31a8372d0c353",
      Hostname: "shop.example.com",
      RegionKey: "eu",
    },
  },
);
```

The region applies to every proxied [DNS record](./dns.md) of the hostname. `Hostname` can start with a wildcard for a single level, such as `*.example.com`. Cloudflare's [list of regions](https://developers.cloudflare.com/data-localization/region-support/) has the keys. Some regions need Cloudflare's approval.

Deploy changes `RegionKey` in place. It refuses a new `ZoneId`, `Hostname` or `Routing`, and can't notice if the live `Routing` differs from your code.

> **If you remove a regional hostname from your code, any Cloudflare data center can decrypt its traffic again.** Deploy doesn't ask you to approve this, because no data is lost. Check that you no longer need the limit, for example for a law or a contract.

Deploy refuses to take over a regional hostname that already exists. If a deploy stops while it creates one, the next deploy can't tell who made it and refuses too. Check it in Cloudflare, and delete it there only if it is yours.

## Service binding

If you bring your own IP prefix to Cloudflare, a service binding sends the traffic for a range of it to a Cloudflare service:

```ts [infra/addresses.ts]
import { addressing } from "@notation/cloudflare/resources";

export const shopAddresses = new addressing.AddressingServiceBinding(
  "binding:shop",
  {
    config: {
      PrefixId: "<prefix ID>",
      Cidr: "203.0.113.0/24",
      ServiceId: "<service ID>",
    },
  },
);
```

Notation doesn't manage the prefix, which Cloudflare must approve first. Cloudflare's API returns the service IDs from [List Services](https://developers.cloudflare.com/api/resources/addressing/subresources/services/methods/list/).

> **A create or a delete takes four to six hours to reach all of Cloudflare's network.** Services on the addresses can fail during that time. Deploy doesn't wait for it. Check in the Cloudflare dashboard that the binding is active before you advertise the prefix.

The first binding of a prefix must cover the whole prefix. Deploy it before you declare bindings for smaller ranges. Delete in the other order, because Cloudflare refuses to delete the first binding while a smaller binding or BGP prefix exists. Cloudflare also has to delete some CDN and Spectrum bindings by hand.

Cloudflare can't change a binding, so deploy refuses every change to one. Deploy also can't notice if the live `Cidr` or `ServiceId` differs from your code.

Deploy never searches for an existing binding to take over. If a deploy stops while it creates one, the next deploy creates it again and prints a warning. Check the prefix in the Cloudflare dashboard first. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`addressing.AddressingRegionalHostname` (`cloudflare/addressing/AddressingRegionalHostname`) has no output of its own:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Required, immutable ID of the zone |
| `Hostname` | Required, immutable hostname in the zone |
| `RegionKey` | Required key of the region, such as `"eu"` |
| `Routing` | Immutable routing method. Cloudflare uses `"dns"` by default |

`addressing.AddressingServiceBinding` (`cloudflare/addressing/AddressingServiceBinding`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and outputs `ServiceBindingId`. Every parameter is required and immutable:

| Parameter | Description |
| :--- | :--- |
| `PrefixId` | ID of your IP prefix |
| `Cidr` | The whole prefix, or a range in it |
| `ServiceId` | ID of the Cloudflare service |
