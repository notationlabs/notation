# 1Password source

`notation.one_password` declares `1password/secrets/OnePasswordSecret`. The Blood declaration records a secret reference and an optional tracking method. The installed client parses the reference, calls `op` and supplies the revision to the engine.

## Prefetch by item

`packages/1password/src/items.ts` groups fields from the same item. It fetches the first item on its own so an interactive unlock can finish before the other requests begin. After that, it can fetch up to eight items concurrently.

A failure to access one item and a failure to authenticate the entire client have different scopes. Keep diagnostics tied to the source that failed. A field value must stay out of the progress messages.

## Check the pinned revision

Without tracking, the revision combines item ID and version. Editing an unrelated field of that item can trigger a consumer update. With tracking, the revision depends on the selected value.

`loadCredential` in `packages/1password/src/resources/onepassword-secret.ts` compares the selected entry with the revision from the source read. The CLI cannot request an arbitrary historical item version. A replacement under the same title has a different ID. A change to an existing item can have a different version. Either can require a fresh deployment.

## Initialize a state client

A managed state store can create an API Credential when provisioning. This is a bootstrap operation. The app's normal credential sources do not run until a deployment store can already be opened. See [the 1Password guide](../providers/1password/sources.md) for the two configurations.
