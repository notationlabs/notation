# Realtime

Cloudflare Realtime sends live audio, video and data between the participants of a call. An SFU app is the account's entry point to it. Your server uses the app's ID and secret to open sessions and to publish and pull tracks.

Deploying an app requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Realtime** or **Realtime Admin** permission on the account (see [Cloudflare Overview](./overview.md)).

Call `notation.cloudflare.realtime_sfu_app` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/calls.blood]
pub fn declare_calls() needs { notation.cloudflare.Infra } {
    let calls = notation.cloudflare.realtime_sfu_app(
        id: "calls",
        app_name: .Some("${notation.Infra.app()}--${notation.Infra.stage()}--calls"),
    )
}
```

`calls.app_id()` is an [output](../../core/outputs-and-contributions.md) with the ID that your server puts in the URL of each request.

## Get the secret

**Notation doesn't output the app's secret or save it in state.** Cloudflare returns a secret only when it creates the app or rotates the secret, so rotate it once after the first deploy to get one. The app keeps its ID:

```sh [Terminal]
curl -X POST \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/realtime/sfu_apps/<app ID>/secrets/rotate"
```

## Change or delete an app

Deploy changes `app_name` in place, and sets it back if someone changed it outside Notation.

Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss of the app ID and secret before they delete an app. Deploy refuses to replace an app or to move it to another account.

If a deploy stops while it creates an app, the next deploy creates another one and prints a warning. Delete the one whose ID isn't `app_id()`. See [Recovery](../../core/recovery.md).

## Reference

`realtime_sfu_app(options: RealtimeSfuAppOptions) -> RealtimeSfuApp` declares `cloudflare/realtime/RealtimeSfuApp`. `app_id()` returns its ID.

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state, of 1 to 64 bytes |
| `app_name` | Name of the app. Defaults to an empty name |
