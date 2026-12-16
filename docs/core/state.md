# State

Every `notation.config.ts` must choose `state`. The store keeps resource records, workflow journals, and deployment holds separate for each `<app>:<stage>`. **Execution stays local**: even with a remote store, the machine running Notation calls the cloud APIs.

| Mode | Behaviour |
| :--- | :--- |
| `sqlite()` | Keep state on one machine or persistent volume |
| `cloudflare.stateStore({ name })` | Let Notation provision a remote store for your app |
| `{ url }` | Connect to a store you manage separately |
| `false` | Deploy from live provider reads without storing state |

## Local database

Import `sqlite` from `@notation/core/config` and set `state: sqlite()` to use `.notation/workflows.db` at the project root. Add `.notation/` to `.gitignore` so local state stays out of source control.

Set `NOTATION_DATABASE_PATH` to point Notation at a different path, such as a persistent volume on a CI runner:

```sh [Terminal]
NOTATION_DATABASE_PATH=/var/lib/notation/workflows.db notation deploy --stage prod
```

Inside the database, Notation isolates resource records by deployment (`<app>:<stage>`) and gives each `deploy` and `destroy` run an execution ID, which names the run in the deployment hold (see [Recovery](./recovery.md)).

## Remote state

### Managed Cloudflare store

A **service** is a composition of resources that satisfies a contract. For example, `cloudflare.stateStore` combines a Worker, a Durable Object and a `workers.dev` route to satisfy Notation's state store contract. You configure the service separately from the resources in `infra/`, so it can start before the app has any state.

Choose a Worker name in your [Cloudflare account](../providers/cloudflare/overview.md). Use 1–63 lowercase letters, digits or hyphens, with no leading or trailing hyphen:

```ts [notation.config.ts]
import * as cloudflare from "@notation/cloudflare/services";
import { defineConfig } from "@notation/core/config";

export default defineConfig({
  app: "orders-app",
  entry: "infra/orders.ts",
  defaultStage: "prod",
  state: cloudflare.stateStore({ name: "orders-state" }),
});
```

1. **First deploy:** Without a `url`, `notation deploy` looks up the Worker by name. It connects to an existing store or creates one if missing. To set up the store before `notation plan` or `notation watch`, run `notation state deploy` instead.
2. **Pin the origin:** The CLI saves the verified `url` in a simple inline `stateStore` call like the one above. If it can't edit the config safely, it prints the line to add manually. Commit the URL, not the token. In an interactive terminal the CLI may offer to commit the config change for you.
3. **Upgrade:** Only `notation state deploy` updates the Worker code. It deploys the runtime bundled with your installed version of `@notation/cloudflare`, so check the package version before running it. Once you pin the URL, app commands connect directly.

If setup stops after Cloudflare creates the Worker, rerun `notation deploy`. Notation waits for Cloudflare to confirm that the Worker is still empty before publishing. If Cloudflare already has the code but the `workers.dev` endpoint is disabled, run `notation state deploy` to enable it. Notation checks that the code and bindings match before enabling the endpoint. If you've already pinned the URL, Notation refuses to replace a missing store or reopen a disabled endpoint. Restore access in Cloudflare first.

Changing `state` does not migrate your deployment history. If you switch from SQLite to a new remote store, Notation will treat your existing resources as new.

**Run only one store deployment at a time.** Store provisioning is stateless and takes no lock. The Worker name is shared across stages. `notation destroy` removes tracked app resources, not the store. There is no `notation state destroy`; retire the Worker manually only after all clients have stopped using its data.

### Unmanaged store

Set `state: { url: "https://state.example.com" }` to connect to an existing coordinator. Notation never provisions or upgrades it. Both forms of remote state require an HTTPS origin without a path, credentials, query or fragment. The client adds the encoded deployment ID and connects over WebSocket.

### State token

Without an explicit `token`, the CLI reads `NOTATION_STATE_TOKEN` from the environment. **Only managed stores** fall back to the project's `.env` if the variable is unset. For a new store, interactive pretty mode outside CI can generate a token and save it in a Git-ignored, untracked `.env`, or copy it to the clipboard and stop. For CI or an existing store, supply the token yourself.

To choose a different source for either remote mode, declare a stateless credential source in the config and pass its reference, not the secret string:

```ts [notation.config.ts]
import * as cloudflare from "@notation/cloudflare/services";
import { defineConfig } from "@notation/core/config";
import { sources } from "@notation/std/stateless";

const token = new sources.Dotenv("state-token", {
  config: { path: ".env.local", key: "ORDERS_STATE_TOKEN" },
});

export default defineConfig({
  app: "orders-app",
  entry: "infra/orders.ts",
  defaultStage: "prod",
  state: cloudflare.stateStore({
    name: "orders-state",
    token: token.credentials.value,
  }),
});
```

For an environment-only source, replace the `token` declaration:

```ts [notation.config.ts]
const token = new sources.Env("state-token", {
  config: { key: "ORDERS_STATE_TOKEN", version: "r1" },
});
```

For an unmanaged store use `state: { url: "https://state.example.com", token: token.credentials.value }`. There is no top-level `secrets` field. Back up the token securely: it grants access to **every deployment on the coordinator**. Changing the client token does not rotate the Worker's secret.

## Stateless deployments

Use `state: false` for standalone bootstrap infrastructure, such as a [custom Cloudflare coordinator](../providers/cloudflare/workers.md#state-coordinator). A managed store needs no separate bootstrap project.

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

- **Deployment holds** – Stateful `deploy` and `destroy` runs acquire an exclusive hold on `<app>:<stage>` before changing app resources, causing overlapping runs to warn and wait. The hold is a lease that the running process renews, so the hold of a crashed run expires within 60 seconds.
- **Checkpointed mutations** – State updates execute inside durable workflow steps with optimistic concurrency checks so replayed steps never overwrite newer state.

## Secret markers

Notation never writes plaintext secrets or minted credentials to state records or workflow logs. Minted credentials persist only as opaque version markers, and external credential sources persist hashed revision fingerprints (see [Secrets](./secrets.md)).

## Programmatic runtime

You can inspect read-only state via `StateBackend` (`DurableStateBackend` and `MemoryStateBackend`), open a local or remote runtime with `NodeDurableRuntime.open()`, or run stateless deployments programmatically with `deployStatelessApp` (see the [Embedded Runtime Reference](../reference/embedded-runtime.md)).
