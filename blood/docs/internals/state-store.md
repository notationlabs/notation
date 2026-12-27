# State store

The deployment ID is `<app>:<stage>`. Local and shared stores expose record reads, writes, removal, acquisition, renewal and release through the native `State` service.

## Local SQLite layout

The default path is `.notation/workflows.db`. The native implementation in `blood/packages/cli/sqlite.blood` uses the same `stores` table as the TypeScript durable runtime.

| Store name | Example store ID |
| --- | --- |
| `notation/resource-state` | `shop%3Adev:lambda:checkout` |
| `notation/deployment-hold` | `shop:dev` |

Only the deployment part of a resource row ID is URL-encoded. The resource ID keeps its colons. A new database at another path describes another deployment history even if the app and stage match.

### Record shape

`state.blood` maps `Record` onto the wire fields of `packages/state/src/state.ts`. The resource type is `type`. The optional `kind` field can identify a credential source. The record retains `provider`, `group`, the original `config`, resolved `params` and the last `output`.

An absent `dependsOn` in an older record is distinct from a known empty list. `lastOperation`, `lastOperationAt`, `needsRead`, `pendingUpdate` and `retired` describe work that can span executions. The codec in `durable.blood` preserves tagged dates and distinguishes actual tags from user objects with a `$type` field.

## Local lease

The lease lasts 60 seconds. A running native holder renews every 15 seconds and verifies its identity inside the write transaction. The native CLI refuses a competing deploy while the hold is active. The TypeScript waiter checks a `blood:` holder within two seconds because direct SQLite writes cannot send a durable store notification.

## Shared store

`State.Shared` owns a connection to the TypeScript state client. The client resolves the token and opens the Cloudflare coordinator. The native process verifies the deployment ID returned by that handshake. The connected client maintains the lease while the engine waits for provider calls.

[State deploy](../cli/state-deploy.md) provisions or upgrades the store separately. Removing the app's resources leaves the coordinator in place. The fake store under `.notation/fake` exercises local planning only. It cannot test cross-engine lease ownership.
