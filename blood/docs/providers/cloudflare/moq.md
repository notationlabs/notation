# Media over QUIC

Media over QUIC (MoQ) is a protocol for live media. Publishers send tracks to a relay, and the relay passes them on to subscribers. Notation manages the relays on Cloudflare's network.

> **`moq_relay` is Untested.** It only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would replace it, even if you approve the loss.

Deploying a relay requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **MoQ Write** permission on the account (see [Cloudflare Overview](./overview.md)).

Call `notation.cloudflare.moq_relay` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/live.blood]
pub fn declare_live() needs { notation.cloudflare.Infra } {
    let relay = notation.cloudflare.moq_relay(
        id: "live",
        relay_name: "${notation.Infra.app()}--${notation.Infra.stage()}--live",
    )
}
```

Publishers and subscribers need a token of the relay. Cloudflare makes two tokens with each relay and shows them only once. **Notation doesn't output these tokens or save them in state.** Create your own after the deploy, with a `POST` to `/accounts/<account ID>/moq/relays/<relay ID>/tokens` of the Cloudflare API.

Deploy changes `relay_name` in place. Notation doesn't manage the upstreams of a relay, and Cloudflare keeps them when deploy changes the name.

**Deleting a relay revokes all of its tokens**, and you can't undo it. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss first.

If a deploy stops while it creates a relay, the next deploy creates another one and prints a warning. Delete the one whose ID isn't `relay_id()`. See [Recovery](../../core/recovery.md).

## Reference

`moq_relay(options: MoqRelayOptions) -> MoqRelay` declares `cloudflare/moq/MoqRelay`. `relay_id()` returns its ID.

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state, of 1 to 64 bytes |
| `relay_name` | Required name. It can't be empty |
