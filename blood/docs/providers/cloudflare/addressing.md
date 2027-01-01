# Addressing

If you bring your own IP prefix to Cloudflare, a service binding sends the traffic for a range of it to a Cloudflare service, such as the CDN.

> **This resource is Untested.** Notation's test account doesn't have its own IP prefix, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it. You can still destroy it.

Deploying a service binding requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **IP Prefixes: Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Service binding

Call `notation.cloudflare.addressing_service_binding` (**Untested**) inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/addresses.blood]
pub fn declare_addresses() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.addressing_service_binding(
        id: "shop-addresses",
        prefix_id: .Id("<prefix ID>"),
        cidr: "203.0.113.0/24",
        service_id: .Id("<service ID>"),
    )
}
```

Notation doesn't manage the prefix, which Cloudflare must approve first. Cloudflare's API returns the service IDs from [List Services](https://developers.cloudflare.com/api/resources/addressing/subresources/services/methods/list/).

> **A create or a delete takes four to six hours to reach all of Cloudflare's network.** Services on the addresses can fail during that time. Deploy doesn't wait for it. Check in the Cloudflare dashboard that the binding is active before you advertise the prefix.

The first binding of a prefix must cover the whole prefix. Deploy it before you declare bindings for smaller ranges. Delete in the other order, because Cloudflare refuses to delete the first binding while a smaller binding or BGP prefix exists. Cloudflare also has to delete some CDN and Spectrum bindings by hand.

Cloudflare can't change a binding, so deploy refuses every change to one. Deploy also can't notice if the live `cidr` or `service_id` differs from your code.

Deploy never searches for an existing binding to take over. If a deploy stops while it creates one, see [Recovery](../../core/recovery.md) before you deploy again, because the account can then have a binding that Notation doesn't know about.

## Reference

`addressing_service_binding(options: AddressingServiceBindingOptions) -> AddressingServiceBinding` declares `cloudflare/addressing/AddressingServiceBinding`. `service_binding_id()` returns its ID. The function derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and deploy refuses to move a binding to another account. Every option is required:

| Option | Description |
| :--- | :--- |
| `id` | Resource ID in state, of 1 to 64 bytes |
| `prefix_id` | Immutable `notation.Reference` to your IP prefix |
| `cidr` | Immutable. The whole prefix, or a range in it |
| `service_id` | Immutable `notation.Reference` to the Cloudflare service |
