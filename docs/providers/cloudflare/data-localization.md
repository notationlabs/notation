# Data Localization

If you bring your own IP addresses to Cloudflare, every Cloudflare data center normally processes their traffic. A prefix binding limits this to the data centers of a region, such as the EU.

> **`DataLocalizationPrefixBinding` is Untested.** Notation's tests don't run it against Cloudflare, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

The account needs Regional Services and Regional Services for BYOIP, which Cloudflare's account team turns on.

Deploying a prefix binding requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **DLS: Write** and **IP Prefixes: Write** permissions on the account (see [Cloudflare Overview](./overview.md)).

## Declare a prefix binding

Declare one with `dataLocalization.DataLocalizationPrefixBinding` from `@notation/cloudflare/resources`. This one keeps the traffic of 16 addresses in the EU:

```ts [infra/regions.ts]
import { dataLocalization } from "@notation/cloudflare/resources";

export const euAddresses = new dataLocalization.DataLocalizationPrefixBinding(
  "binding:eu",
  {
    config: {
      PrefixId: "<IP prefix ID>",
      Cidr: "203.0.113.16/28",
      RegionKey: "eu",
    },
  },
);
```

Notation doesn't manage the prefix or the regions. Copy the ID of the prefix from Cloudflare. `Cidr` must be a smaller range inside that prefix. To cover the whole prefix, bind the ranges that it consists of. If two bindings contain the same address, the one with the smaller range applies.

**A new binding can take four to six hours to work, and deploy doesn't wait for it.** Bind addresses that aren't in use yet, because the change interrupts their traffic. Before you send traffic to them, check that the state of the binding is `active` with Cloudflare's [Addressing API](https://developers.cloudflare.com/api/addressing/prefixes/service-bindings/), which uses the same binding ID.

## Change or delete a prefix binding

- **A new `RegionKey`** changes the binding in place. This can also take four to six hours, and interrupts the traffic of addresses in use.
- **A new `Cidr` or `PrefixId`** needs a new binding, so deploy refuses it. Declare a second binding, and remove the first one once the new one is active. Deploy doesn't notice if these values differ from your code.
- **A delete** lets every data center process the traffic again, and can interrupt it. Deploy doesn't ask you to approve the delete, so check `notation plan` if a law or a contract requires the region.

## Bindings that already exist

Deploy never takes over an existing binding. The create fails if the range already has one. The same error appears when an earlier deploy stopped while it created the binding. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`dataLocalization.DataLocalizationPrefixBinding` derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. A binding can't move to another account, so deploy refuses a change to it. The output `PrefixBindingId` is the ID of the binding.

| Parameter | Description |
| :--- | :--- |
| `PrefixId` | Required, immutable ID of your IP prefix |
| `Cidr` | Required, immutable range inside the prefix |
| `RegionKey` | Required key of the region, such as `"eu"` or `"us"`, or of a custom region |
