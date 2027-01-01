# Data Localization

If you bring your own IP addresses to Cloudflare, every Cloudflare data center normally processes their traffic. A prefix binding limits this to the data centers of a region, such as the EU.

> `data_localization_prefix_binding` is **Untested**. Notation's tests don't run it against Cloudflare, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

The account needs Regional Services and Regional Services for BYOIP, which Cloudflare's account team turns on.

Deploying a prefix binding requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **DLS: Write** and **IP Prefixes: Write** permissions on the account (see [Cloudflare Overview](./overview.md)).

## Declare a prefix binding

Declare one with `notation.cloudflare.data_localization_prefix_binding`. This one keeps the traffic of 16 addresses in the EU:

```blood [infra/regions.blood]
pub fn declare_regions() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.data_localization_prefix_binding(
        id: "eu",
        prefix_id: .Id("<IP prefix ID>"),
        cidr: "203.0.113.16/28",
        region_key: .Id("eu"),
    )
}
```

Notation doesn't manage the prefix or the regions. Copy the ID of the prefix from Cloudflare. `cidr` must be a smaller range inside that prefix. To cover the whole prefix, bind the ranges that it consists of. If two bindings contain the same address, the one with the smaller range applies.

**A new binding can take four to six hours to work, and deploy doesn't wait for it.** Bind addresses that aren't in use yet, because the change interrupts their traffic. Before you send traffic to them, check that the state of the binding is `active` with Cloudflare's [Addressing API](https://developers.cloudflare.com/api/addressing/prefixes/service-bindings/), which uses the same binding ID.

## Change or delete a prefix binding

- **A new `region_key`** changes the binding in place. This can also take four to six hours, and interrupts the traffic of addresses in use.
- **A new `cidr` or `prefix_id`** needs a new binding, so deploy refuses it. Declare a second binding, and remove the first one once the new one is active. Deploy doesn't notice if these values differ from your code.
- **A delete** lets every data center process the traffic again, and can interrupt it. Deploy doesn't ask you to approve the delete, so check `notation plan` if a law or a contract requires the region.

## Bindings that already exist

Deploy never takes over an existing binding. The create fails if the range already has one. The same error appears when an earlier deploy stopped while it created the binding. See [Recovery](../../core/recovery.md).

## Reference

`data_localization_prefix_binding(options: DataLocalizationPrefixBindingOptions) -> DataLocalizationPrefixBinding` declares `cloudflare/data-localization/DataLocalizationPrefixBinding`. `prefix_binding_id()` returns its ID. The function derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and deploy refuses to move a binding to another account.

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state, of 1 to 64 bytes |
| `prefix_id` | Required, immutable ID of your IP prefix |
| `cidr` | Required, immutable range inside the prefix |
| `region_key` | Required key of the region, such as `.Id("eu")` or `.Id("us")`, or of a custom region |
