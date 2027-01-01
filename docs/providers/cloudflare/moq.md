# Media over QUIC

Media over QUIC (MoQ) is a protocol for live media. Publishers send tracks to a relay, and the relay passes them on to subscribers. Notation manages the relays on Cloudflare's network.

> **`MoqRelay` is Untested.** It only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) a relay, even with `--override-loss-protection`.

Deploying a relay requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **MoQ Write** permission on the account (see [Cloudflare Overview](./overview.md)). Realtime permissions aren't enough.

Declare a relay with `moq.MoqRelay` from `@notation/cloudflare/resources`:

```ts [infra/live.ts]
import { deployment } from "@notation/core";
import { moq } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const relay = new moq.MoqRelay("relay:live", {
  config: { RelayName: `${app}--${stage}--live` },
});
```

The output `RelayId` is the ID of the relay.

## Connect to a relay

Publishers and subscribers need a token of the relay. Cloudflare makes two tokens with each relay and shows them only once. **Notation doesn't output these tokens or save them in state.** Create your own after the deploy, with a `POST` to `/accounts/<account ID>/moq/relays/<RelayId>/tokens` of the Cloudflare API. Notation doesn't manage tokens.

## Change or delete a relay

Deploy changes `RelayName` in place, and sets it back if someone changed it outside Notation.

Notation doesn't manage the upstreams of a relay, which are other publishers that it can fall back to. A new relay has none. Cloudflare keeps the upstreams that you set when deploy changes the name.

**Deleting a relay revokes all of its tokens**, and you can't undo it. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss first.

If a deploy stops while it creates a relay, the next deploy creates another one and prints a warning. Delete the relay whose ID isn't the `RelayId` of your deployment.

## Reference

`moq.MoqRelay` (`cloudflare/moq/MoqRelay`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and deploy refuses to move a relay to another account.

| Parameter | Description |
| :--- | :--- |
| `RelayName` | Required name. It can't be empty |

The output `RelayId` is the relay's ID.
