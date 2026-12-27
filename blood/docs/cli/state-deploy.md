# notation state deploy

Provision or upgrade the Cloudflare Worker that coordinates [shared state](../core/state.md). This command runs separately from the app deployment. It can prepare the store before the first live plan.

## Declare a managed store

Choose a Worker name for the store and a source for the access token. The following configuration is for a new store.

```blood [main.blood]
let store = notation.SharedState {
    name: "shop-state",
    token: .Generate(.Dotenv { path: ".env", key: "NOTATION_STATE_TOKEN" }),
}
```

Set `state: .Some(store)` on the app. Add `.env` to `.gitignore` and leave the file untracked. The path is relative to the package. The [starter](../core/quickstart.md) uses `app/.env`.

The state client comes from `@notation/cli` and the Worker runtime from `@notation/cloudflare`. Install the packages together. Set the [Cloudflare credentials](../providers/cloudflare/overview.md) for the store account.

## Provision the Worker

Run a single store deployment at a time. The coordinator provides the app lock, so setting up the coordinator itself is a stateless operation.

```sh [Terminal]
notation state deploy --live --stage dev
```

The client looks up the Worker by name. On first creation it can initialise a missing token in the configured writable source. It verifies the store URL and writes the URL into `main.blood` when it finds a single `notation.SharedState` literal with `name` first. If you set `src: "blood"` in `package.blood`, the client edits `blood/main.blood`. For a computed store, add the URL it reports yourself.

Commit the URL. Keep the token private and accessible to the other machines that deploy this app. A stage selects the app settings. Several stages can use the same store.

## Reuse or upgrade

A live app deploy can provision a new store before the URL is pinned. Once you pin it, app commands connect to the origin. To upgrade the Worker code, install the intended provider version and rerun `notation state deploy --live`. Use `--json` to capture the verified `url`.

If the CLI reports that the store is too old, upgrade the existing Worker. A client using Durable 0.12 needs a coordinator that supports `heap.readHistory`. Keep the same URL and token so both engines continue to see the same resources. For an unmanaged store, ask the operator to upgrade it.

For an existing store, supply the original token. A new token in your shell cannot rotate a secret on an existing Worker. If the endpoint is unavailable, check the original account and restore access before continuing.

[Destroy](./destroy.md) leaves the coordinator in place. An app that only supplies an existing URL and token uses an unmanaged store and cannot upgrade it with this command.
