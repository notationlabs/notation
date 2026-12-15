# State

By default, Notation stores deployed resource state alongside a durable workflow journal in a local SQLite database. You can also connect deployments to a remote state coordinator with `state: { url }`, or run without a state store using `state: false` for bootstrap infrastructure.

| Mode | Behaviour |
| :--- | :--- |
| Local SQLite | Default backend at `.notation/workflows.db`, supporting all commands |
| Remote state | Connects to a remote Durable coordinator over WebSocket using `state: { url }` and `NOTATION_STATE_TOKEN`, supporting all commands |
| Stateless | Uses live provider reads with no database via `state: false`, supporting `compile`, `deploy`, `watch`, and `viz` |

## Local database

By default, Notation writes workflow journals and resource records to `.notation/workflows.db` at the project root. Add `.notation/` to `.gitignore` so local state stays out of source control.

Set `NOTATION_DATABASE_PATH` to point Notation at a different path, such as a persistent volume on a CI runner:

```sh [Terminal]
NOTATION_DATABASE_PATH=/var/lib/notation/workflows.db notation deploy --stage prod
```

Inside the database, Notation isolates resource records by deployment (`<app>:<stage>`) and gives each `deploy` and `destroy` run an execution ID, which names the run in the deployment hold (see [Recovery](./recovery.md)).

## Remote state

Set `state: { url }` in `notation.config.ts` to store resource records, workflow journals, and deployment holds in a remote coordinator instead of a local SQLite file:

```ts [notation.config.ts]
import { defineConfig } from "@notation/core/config";

export default defineConfig({
  app: "orders-app",
  entry: "infra/orders.ts",
  defaultStage: "prod",
  state: { url: "https://state.example.com" },
});
```

Export `NOTATION_STATE_TOKEN` in the environment before running `plan`, `deploy`, `destroy`, `watch`, or `dashboard`:

```sh [Terminal]
export NOTATION_STATE_TOKEN="your-coordinator-token"
notation deploy --stage prod
```

Key requirements for remote state:

- **HTTPS origin only** – `state.url` must be an HTTPS origin with no path, credentials, or query string. Notation connects to `<url>/<encodeURIComponent(app:stage)>`.
- **No fallback to SQLite** – Commands fail if `NOTATION_STATE_TOKEN` is missing or empty, or if a caller passes `databasePath` programmatically alongside remote state.
- **Coordinator-wide token** – `NOTATION_STATE_TOKEN` grants access to every deployment hosted on that coordinator and is scrubbed from error output. Rotate the token while no deployments are running so active clients do not need to reconnect mid-run.
- **Remote clock for holds** – Deployment hold leases use the remote store's clock rather than the local machine clock, so a skewed host clock does not expire a hold early.
- **Initial connection** – Notation tries to connect up to four times, waiting 1, 2, then 4 seconds between attempts. Cancelling a deployment interrupts the wait. If a connection finishes opening after cancellation, Notation closes it.

## Stateless deployments

Use `state: false` to deploy the [Cloudflare state coordinator](../providers/cloudflare/workers.md#state-coordinator) before you have a remote store. Keep this configuration in a separate project from the applications that use the coordinator.

```ts [notation.config.ts]
import { defineConfig } from "@notation/core/config";

export default defineConfig({
  app: "bootstrap",
  entry: "infra/main.ts",
  defaultStage: "prod",
  state: false,
});
```

Import resources from `/stateless` subpaths, such as `@notation/std/stateless`:

```ts [infra/main.ts]
import { fs, sources } from "@notation/std/stateless";

export const bundle = new fs.File("bundle", {
  config: { filePath: "code/index.mjs" },
});

export const token = new sources.Env("token", {
  config: { key: "STATE_TOKEN", version: "r1" },
});
```

Because Notation reads live provider state directly and writes no database, stateless deployments carry strict limits:

- **Single writer** – Notation takes no lock. Run one deployment at a time against the same resources.
- **No orphan deletion or teardown** – Removing a resource from code leaves it in place at the provider. `notation plan`, `notation destroy`, and `notation dashboard` exit with an error, and existing `.notation/workflows.db` files are untouched.
- **Explicit stage naming** – Changing `--stage` does not change explicit resource names. Call `deployment()` from `@notation/core` and include `stage` in resource names yourself when each stage needs separate resources.
- **Graph restrictions** – Every resource in a stateless deployment must come from a `/stateless` subpath, and a stateful project rejects any stateless resource. Dependency cycles and dependencies declared outside the active graph fail before any provider call. Credential references are allowed only on `sensitive` fields.

## Tracked records

Local and remote stores keep one record per deployed resource or credential source, keyed by its logical `id`:

| Category | Stored data |
| :--- | :--- |
| Identity | Logical `id`, resource `type`, `provider` package, and `group` membership |
| Configuration | Desired inputs, last applied parameters, and provider outputs |
| Dependencies | Sorted `dependsOn` IDs for orphan sweeps and teardown order |
| Lifecycle status | Current operation state and last update timestamp |
| Retired instances | Older instances kept after create-first replacement until deleted |

The persisted `provider` package lets Notation load resource classes during orphan cleanup even after declarations are removed. Deleting a resource removes its record once any retired instances finish deleting.

## Concurrency locks

Notation protects deployment state from concurrent modifications at two levels:

- **Deployment holds** – Every `deploy` and `destroy` acquires an exclusive hold on `<app>:<stage>` before making provider calls, causing overlapping runs to warn and wait. The hold is a lease that the running process renews, so the hold of a crashed run expires within 60 seconds.
- **Checkpointed mutations** – State updates execute inside durable workflow steps with optimistic concurrency checks so replayed steps never overwrite newer state.

## Secret markers

Notation never writes plaintext secrets or minted credentials to state records or workflow logs. Minted credentials persist only as opaque version markers, and external credential sources persist hashed revision fingerprints (see [Secrets](./secrets.md)).

## Programmatic runtime

You can inspect read-only state via `StateBackend` (`DurableStateBackend` and `MemoryStateBackend`), open a local or remote runtime with `NodeDurableRuntime.open()`, or run stateless deployments programmatically with `deployStatelessApp` (see the [Embedded Runtime Reference](../reference/embedded-runtime.md)).
