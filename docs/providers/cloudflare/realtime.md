# Realtime

Cloudflare Realtime sends live audio, video and data between the participants of a call. An SFU app is the account's entry point to it. Your server uses the app's ID and secret to open sessions and to publish and pull tracks. SFU stands for selective forwarding unit, a server that receives each track once and forwards it to the participants.

Deploying an app requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Realtime** or **Realtime Admin** permission on the account (see [Cloudflare Overview](./overview.md)).

## Declare an SFU app

Declare an app with `realtime.RealtimeSfuApp` from `@notation/cloudflare/resources`:

```ts [infra/calls.ts]
import { deployment } from "@notation/core";
import { realtime } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const calls = new realtime.RealtimeSfuApp("sfu:calls", {
  config: { AppName: `${app}--${stage}--calls` },
});
```

`AppName` is a label that your users don't see. The output `AppId` is the ID that your server puts in the URL of each request. Read it with `calls.outputRef("AppId")`.

Requests to a new app can fail with `not_found` for a short time. Retry them as the response says.

## Get the secret

Your server also sends the app's secret. **Notation doesn't output the secret or save it in state.** Cloudflare returns a secret only when it creates the app or rotates the secret, so rotate it once after the first deploy to get one:

```sh [Terminal]
curl -X POST \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/realtime/sfu_apps/<AppId>/secrets/rotate"
```

The app keeps its ID. Store the secret from the response where your server reads its [secrets](./secrets.md).

## Change or delete an app

Deploy changes `AppName` in place, and sets it back if someone changed it outside Notation. If you remove `AppName`, the name becomes empty.

Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss of the app ID and secret before they delete an app. Deploy refuses to replace an app, or to move it to another account, because a new app has another ID and secret.

If a deploy stops while it creates an app, the next deploy creates another one and prints a warning. Delete the app whose ID isn't the `AppId` of your deployment.

## TURN keys

Notation has no resource for TURN keys. Cloudflare returns the secret of a key only when it creates the key, and the secret can't be changed later. Create the key outside Notation and save its secret at once.

## Reference

`realtime.RealtimeSfuApp` (`cloudflare/realtime/RealtimeSfuApp`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`.

| Parameter | Description |
| :--- | :--- |
| `AppName` | Name of the app. It doesn't have to be unique. Defaults to an empty name |

The output `AppId` is the app's ID.
