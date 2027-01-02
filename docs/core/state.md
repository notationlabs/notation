# State

Use a managed Cloudflare store so your teammates and CI can update the same resources. Notation records what it deployed and where each run stopped, separately for each `<app>:<stage>`. The machine running Notation still makes the cloud API calls.

| Mode                                     | Behaviour                                             |
| :--------------------------------------- | :---------------------------------------------------- |
| `cloudflare.stateStore({ name, token })` | Let Notation create and manage the store for your app |
| `{ url, token }`                         | Connect to a store you manage separately              |
| `sqlite()`                               | Keep an isolated database for local tests             |
| `false`                                  | Deploy from live provider reads without storing state |

## Remote state

### Managed Cloudflare store

A **service** is a composition of resources that satisfies a contract. For example, `cloudflare.stateStore` combines a Worker, a Durable Object and a `workers.dev` route to satisfy Notation's state store contract. You configure the service separately from the resources in `infra/`, so it can start before the app has any state.

Choose a Worker name in your [Cloudflare account](../providers/cloudflare/overview.md). Use 1–63 lowercase letters, digits or hyphens, with no leading or trailing hyphen. To let Notation generate the token, add `.env` to `.gitignore`, leave it untracked and pass a [writable credential](./secrets.md#external-sources-writable-credentials) directly to `stateStore`:

```ts [notation.config.ts]
import * as cloudflare from "@notation/cloudflare/services";
import { defineConfig } from "@notation/core/config";
import { secrets } from "@notation/std/stateless";

export default defineConfig({
  app: "orders-app",
  entry: "infra/orders.ts",
  defaultStage: "dev",
  state: cloudflare.stateStore({
    name: "orders-state",
    token: new secrets.Dotenv("state-token", {
      config: { path: ".env", key: "NOTATION_STATE_TOKEN" },
    }),
  }),
});
```

1. **First deploy:** Without a `url`, `notation deploy` looks up the Worker by name. It connects to an existing store or creates one if missing. To set up the store before `notation plan` or `notation watch`, run `notation state deploy` instead.
2. **Pin the origin:** The CLI saves the verified `url` in a simple inline `stateStore` call like the one above. If it can't edit the config safely, it prints the line to add manually. Commit the URL, not the token. In an interactive terminal the CLI may offer to commit the config change for you.
3. **Upgrade** – Once you pin the URL, app commands connect directly. Even a plan requires a coordinator that checks the deployment lock. Follow the [upgrade instructions](../cli/state-deploy.md#upgrade-the-runtime) before switching versions.

If setup stops after Cloudflare creates the Worker, rerun `notation deploy`. Notation waits for Cloudflare to confirm that the Worker is still empty before publishing. If Cloudflare already has the code but the `workers.dev` endpoint is disabled, run `notation state deploy` to enable it. Notation checks that the code and bindings match before enabling the endpoint. If you've already pinned the URL, Notation refuses to replace a missing store or reopen a disabled endpoint. Restore access in Cloudflare first.

#### Switching from the local database

Changing `state` does not move the records of your deployments. `plan`, `deploy`, `watch` and `destroy` stop if the shared store has no records of the stage and the local database on your machine has some. Without this check, a deploy would create every resource again. You can then do one of these:

- **Keep the resources** – Remove the shared store from `notation.config.ts` and go on with the local database.
- **Start again in the shared store** – Remove the shared store from the config, run `notation destroy --stage <stage>` for the affected stage, add the store again and deploy. This deletes the resources and their data.
- **Ignore an old database** – Move `.notation/workflows.db` aside only if none of its stages still manage live resources.

Plan checks when it reads the stage. Deploy and destroy check under the stage lock, so they see records left by the previous holder. Watch checks on each stateful deploy.

If both stores have records for the stage, the command warns and uses only the shared store. Notation can only check the machine that you run it on, so a colleague or CI gets no message about your local database.

**Run only one store deployment at a time.** Store provisioning is stateless and takes no lock. The Worker name is shared across stages. `notation destroy` removes tracked app resources, not the store. There is no `notation state destroy`; retire the Worker manually only after all clients have stopped using its data.

### Unmanaged store

Set `state` to the coordinator's `url` and a `token` credential reference. Notation never provisions or upgrades this store. Both forms of remote state require an HTTPS origin without a path, credentials, query or fragment. The client adds the encoded deployment ID and connects over WebSocket.

The Worker of an unmanaged store can use the same coordinator as a managed store:

```ts [state-worker.ts]
export { default, State } from "@notation/cloudflare/coordinator";
```

It needs a binding `STATE_DO` to the SQLite Durable Object class `State`, a secret `STATE_TOKEN`, a version metadata binding `VERSION`, and the compatibility flag `nodejs_compat`.

### State token

**Every remote store requires an explicit `token`. Use a nonblank, single-line value.** Declare its stateless source in `notation.config.ts`, not in the app. Notation reads only the source you choose. Exporting `NOTATION_STATE_TOKEN` in the shell won't override the starter's `.env` file.

To share access without copying `.env` between machines, store the token with one of the [secret providers](secrets.md#secret-providers).

For a **new managed store**, `stateStore` supplies the generator. Leave `initialValue` and `value` unset on `secrets.Dotenv`. If the key is missing, Notation saves 32 random bytes as a hex string before provisioning. It reuses an existing non-empty value, including on retries.

For an **existing store**, Notation never generates a replacement. Restore the original token to the configured source on each machine, including CI. Back it up securely because it grants access to **every deployment on the coordinator**. Changing the client token does not rotate the Worker's secret.

To supply a token yourself, pass `.credentials.value` instead of a writable secret. For example, read an environment variable in CI:

```ts [notation.config.ts]
import { defineConfig } from "@notation/core/config";
import { sources } from "@notation/std/stateless";

const token = new sources.Env("state-token", {
  config: { key: "NOTATION_STATE_TOKEN" },
});

export default defineConfig({
  app: "orders-app",
  entry: "infra/orders.ts",
  defaultStage: "dev",
  state: {
    url: "https://state.example.com",
    token: token.credentials.value,
  },
});
```

For a managed store, keep `cloudflare.stateStore` and its `name` and any pinned `url`. Set `token: token.credentials.value` there instead. A reference always requires an existing value, even during store creation.

## Local database

For isolated tests, import `sqlite` from `@notation/core/config` and set `state: sqlite()` in your test config. Notation writes `.notation/workflows.db` at the project root. Add `.notation/` to `.gitignore`.

Set `NOTATION_DATABASE_PATH` to use a separate database for a test run. Keep it until you've destroyed the test resources. Other machines can't update or remove those resources without access to the same database.

## Upgrading from v0.40.0

The first deploy or destroy with a newer CLI renames the resource IDs in the state, such as `sqs-queue:orders` to `aws:sqs-queue:orders`. It doesn't change or replace a cloud resource. `plan` and `status` leave the state as it is.

After the rename, v0.40.0 refuses to work with that stage, and you can't go back. Its error names a record called `Notation state v2 (upgrade the CLI)`. The TypeScript CLI also tells you to destroy the stack. **Don't destroy it.** Upgrade the CLI on that machine.

1. Pause CI and stop watchers. Let deploys and destroys finish in every stage that shares the store.
2. Update the CLI and the Notation packages together on every machine and CI job.
3. For a shared store, [upgrade the coordinator](../cli/state-deploy.md#upgrade-the-runtime) once. A local database needs no upgrade.
4. Run `notation plan --stage <stage>` for each stage. If it asks for `--confirm-target`, check where the resources are and pass the AWS account and region.
5. Run `notation deploy --stage <stage>` for each stage.
6. Update your scripts and CI jobs, then start them again. Use the new IDs, pass `--json` where a script reads the output, and pass `--yes` where a job [deletes data](../cli/deploy.md#approving-data-loss) without a person to approve it.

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

| Category          | Stored data                                                                                                                |
| :---------------- | :------------------------------------------------------------------------------------------------------------------------- |
| Identity          | Logical `id`, resource `type`, `provider` package, and `group` membership                                                  |
| Configuration     | Desired inputs, last applied parameters, and provider outputs, with a hash in place of most [secret values](#secret-values) |
| Dependencies      | Sorted `dependsOn` IDs for orphan sweeps and teardown order                                                                |
| Lifecycle status  | Current operation state and last update timestamp                                                                          |
| Retired instances | Older instances kept after create-first replacement until deleted                                                          |

The persisted `provider` package lets Notation load resource classes during orphan cleanup even after declarations are removed. Deleting a resource removes its record once any retired instances finish deleting.

## Concurrency locks

Notation protects deployment state from concurrent modifications at two levels:

- **Deployment holds** – Stateful `deploy` and `destroy` runs acquire an exclusive hold on `<app>:<stage>` before changing app resources, causing overlapping runs to warn and wait. The hold is a lease that the running process renews, so the hold of a crashed run expires within 60 seconds.
- **Checkpointed mutations** – State updates execute inside durable workflow steps with optimistic concurrency checks so replayed steps never overwrite newer state.

## Secret values

State, workflow logs, plans, events and errors have something else in place of most secrets. What that is depends on how you pass the secret:

| Secret                                                                                         | In state                      |
| :--------------------------------------------------------------------------------------------- | :---------------------------- |
| A [credential](./secrets.md), such as `stripeKey.credentials.value`                            | The version of the credential |
| Any other value of a sensitive parameter, such as an environment variable of a Lambda function | A salted hash of the value    |

Here is the record of a function whose code sets `STAGE` to `"prod"`:

```json
{
  "Environment": {
    "Variables": { "STAGE": { "$sensitive": "scrypt:5d0c3b1f…" } }
  }
}
```

Deploy compares the hashes, so it still finds a changed value. It sends the value from your code to the provider.

- **Some sensitive values can still be stored as plain text.** This can happen when a secret of one resource is used inside a larger setting of another. Plans and errors can show such a value too. So keep protecting your state, plans and logs as you would protect a secret, and pass passwords and tokens as [credentials](./secrets.md), which this doesn't affect.
- **Someone who reads the state can guess a short value** and check the guess against its hash. Use a credential for a password.
- **Parameters that aren't sensitive are stored as text.** Don't put a secret in a description or a tag.

Sometimes deploy needs a value that is neither in your code nor returned by the provider. It then stops, and the error says what to do. For example, a resource takes a token that the provider showed only once.

### Upgrading from v0.45.0

Before v0.46.0, state held these values as text. The first deploy with a newer CLI replaces [most of them](#secret-values) with hashes, without changing a cloud resource.

**Everyone who deploys an app has to upgrade together, CI included.** An older CLI takes each hash for a changed value. It would update or replace the resource, and write the value into the state again.

Older workflow logs keep the values, in the shared store or in `.notation/workflows.db`. If someone could read them who shouldn't know a secret, change that secret.

## Programmatic runtime

You can inspect read-only state via `StateBackend` (`DurableStateBackend` and `MemoryStateBackend`), open a local or remote runtime with `NodeDurableRuntime.open()`, or run stateless deployments programmatically with `deployStatelessApp` (see the [Embedded Runtime Reference](../reference/embedded-runtime.md)).
