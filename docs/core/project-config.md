# Project Config

`notation.config.ts` tells Notation which app to deploy, where to find the infrastructure code and where to store deployment state.

Export a default configuration using `defineConfig` from `@notation/core/config`:

```ts [notation.config.ts]
import * as cloudflare from "@notation/cloudflare/services";
import { defineConfig } from "@notation/core/config";
import { secrets } from "@notation/std/stateless";

export default defineConfig({
  app: "orders-app",
  entry: "infra/orders.ts",
  state: cloudflare.stateStore({
    name: "orders-state",
    token: new secrets.Dotenv("state-token", {
      config: { path: ".env", key: "NOTATION_STATE_TOKEN" },
    }),
  }),
  defaultStage: "dev",
});
```

`defineConfig` configures your application identity, root infrastructure entry, fallback stage, and module folder overrides:

| Field | Purpose |
| :--- | :--- |
| `app` | Short lowercase identifier for your application |
| `entry` | Relative path to your root infrastructure module |
| `defaultStage` | Target stage used when `--stage` is omitted |
| `files` | Custom globs overriding `infra/`, `runtime/`, and `shared/` |
| `state` | [State storage](#state-storage) for the app |

`app`, `entry`, and `state` are required; `defaultStage` and `files` are optional. `defineConfig` is also re-exported from `@notation/core`.

## Naming constraints

Both `app` and stage names (`defaultStage` or `--stage`) use 1 to 32 lowercase ASCII letters, digits, or single hyphens (`a-z`, `0-9`, `-`), with no leading, trailing, or double hyphens (`--`). Because Notation generates physical cloud names in `<app>--<stage>--<base>-<instance>` format, forbidding `--` prevents naming collisions across apps and stages.

## Deployment stages

Notation identifies each isolated deployment by `<app>:<stage>`, such as `orders-app:prod`. Pass `--stage` to target another environment without editing `notation.config.ts`:

```sh [Terminal]
@pm.run("notation", "plan --stage prod")
```

> [!CAUTION]
> **A new `app` name starts a new deployment**
>
> The resources under the old name keep running, and you keep paying for them. To remove them, run `notation destroy` while the config still has the old name. This deletes their data too.

When `--stage` is omitted, Notation falls back to `defaultStage` (or fails if neither is set).

### Reading the active stage

Infrastructure code can call `deployment()` from `@notation/core` to branch settings by environment during evaluation:

::code-group

```ts [infra/orders.ts (AWS)]
import { deployment } from "@notation/core";
import { queue } from "@notation/aws/sqs";
import { Order } from "../shared/schema";

const { stage } = deployment();

export const orderQueue = queue({
  id: "orders",
  schema: Order,
  messageRetentionPeriod: stage === "prod" ? 1_209_600 : 3_600,
});
```

```ts [infra/orders.ts (Cloudflare)]
import { deployment } from "@notation/core";
import { kv } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const orderCache = new kv.KVNamespace("orders-cache", {
  config: { Title: `${app}-${stage}-orders-cache` },
});
```

::

Calling `deployment()` outside infrastructure evaluation throws an error.

## Custom layouts

By default, Notation looks for `infra/**`, `runtime/**`, and `shared/**` relative to `notation.config.ts`. Set `files` to map an existing `src/` layout or exclude test files:

```ts [notation.config.ts]
import * as cloudflare from "@notation/cloudflare/services";
import { defineConfig } from "@notation/core/config";
import { secrets } from "@notation/std/stateless";

export default defineConfig({
  app: "orders-app",
  entry: "src/infra/orders.ts",
  state: cloudflare.stateStore({
    name: "orders-state",
    token: new secrets.Dotenv("state-token", {
      config: { path: ".env", key: "NOTATION_STATE_TOKEN" },
    }),
  }),
  defaultStage: "dev",
  files: {
    infra: ["src/infra/**", "!src/infra/**/*.test.ts"],
    runtime: ["src/functions/**", "!src/functions/**/*.test.ts"],
    shared: "src/shared/**",
  },
});
```

Omitted keys keep their default globs, setting a key to `[]` disables that module kind, and overlapping globs fail the build so every file has at most one role.

## State storage

The first `notation deploy` creates the [managed Cloudflare store](./state.md#remote-state-managed-cloudflare-store) named `orders-state`. Commit the `url` the CLI adds to your config. Teammates and CI use that URL and a [state token](./state.md#remote-state-state-token) to access the same deployment history.

Use [SQLite for isolated tests](./state.md#local-database). If an existing project previously omitted `state`, set `state: sqlite()` to keep its history. Switching to a new store does not migrate existing records.

## Multiple configs

In monorepos or multi-service directories, pass `--config` to target a specific config file from anywhere:

```sh [Terminal]
@pm.run("notation", "deploy --config apps/orders/jobs.config.ts --stage staging")
```

Without `--config`, Notation walks upward from the working directory until it finds `notation.config.ts` or hits a `package.json`. The config file's directory becomes the project root for `entry`, `files`, and `dist/`.
