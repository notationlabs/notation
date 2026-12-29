# Moving from TypeScript

Compare plans before you switch to Blood. Check every proposed replacement. Deploy identifies each deployment by its **store, app name, and stage**, and tracks each resource by its **ID and type**. Keep those values identical across both implementations.

## Start with the original app

If the deployment is from v0.40.0, [upgrade it](./state.md#upgrading-from-v0400) first. Use the same release for both engines, because an older CLI refuses a stage that a newer one has deployed.

Before porting any declarations, verify that the native CLI reads the existing TypeScript project and produces the expected plan. Keep Node.js, `@notation/cli` and your provider packages installed in the app or its workspace, and [install the native CLI](../cli/overview.md#install) at the same version. If you use shared state, [upgrade the coordinator](../cli/state-deploy.md#upgrade-the-runtime) before either plan. Then run both plans from the TypeScript project root.

```sh [Terminal]
pnpm exec notation plan --stage dev --json > old-plan.ndjson
notation plan --live --config notation.config.ts --stage dev --json > new-plan.ndjson
```

The first command runs the TypeScript CLI. The second runs the native Blood CLI, which asks the TypeScript CLI for the graph and computes parameter values when outputs resolve. This lets you validate the reconciler engine before rewriting any declarations.

You can [keep both languages in the same project](./project-config.md#keep-both-languages-in-the-same-project). For SQLite deployments where the two projects live in different directories, export `NOTATION_DATABASE_PATH` to the absolute path of the original database before running either CLI. For shared state, keep the same pinned HTTPS `url` and token source. Stop any running watch process before switching writers.

Node.js still builds JavaScript bundles and runs your custom providers. Independent plan reads and provider operations can overlap. Keep request-specific values local to each call. When no profile is set, Blood uses a complete pair of exported AWS keys directly. Otherwise it asks the app's AWS SDK for credentials, so a container role works without the AWS CLI.

### Classes that change a built-in type

Blood has native implementations of built-in types in `aws/`, `cloudflare/`, `std/` and `build/`. It runs the operations of your own [resource classes](../../../docs/authoring/resources.md), but never those of a class that extends a built-in one. It would skip the `rejectChange` of your subclass of `queues.Queue`, for example. So `plan`, `deploy` and `destroy` stop before they read or change a resource, and name the class and the members that it changes. Add `--engine typescript` to the command to keep the class, or remove the change. A subclass can still set its config in the constructor, add members or use `deriveParams`, because the app evaluates those for both engines.

If a resource has left the code, Blood checks the provider package in its record. If a different package managed a built-in type, use the TypeScript engine with that package installed to remove the resource.

## Keep resource identities stable

Match the app name, stage, API IDs, route keys, function IDs, and storage IDs between TypeScript and Blood.

::code-group

```ts [infra/shop.ts]
const shopApi = api({ id: "shop" });
const routes = router(shopApi);
routes.get("/prices/{item}", () => price);
routes.post("/orders", () => checkout);
```

```blood [infra/shop.blood]
let api = notation.aws.api(id: "shop")
api.get("/prices/{item}", runtime.price.lambda())
api.post("/orders", runtime.checkout.lambda())
```

::

By default, a Blood handler takes its ID from its function path after `runtime`. If you rename `checkout` to `take_order`, set `id: .Some("checkout")` in `lambda_with` to preserve the existing resource ID.

| Resource ID | Blood declaration |
| :--- | :--- |
| `aws:api:shop` | `notation.aws.api(id: "shop")` |
| `aws:lambda:checkout` | `runtime.checkout.lambda()` |
| `aws:sqs-queue:orders` | `@notation.aws.Queue(id: "orders")` |
| `cloudflare:worker:views-count` | `runtime.views.count.worker(options)` |
| `cloudflare:kv-namespace:view-counts` | `@notation.cloudflare.Kv(id: "view-counts")` |

Match the JSON wire format for queued messages, KV values, and RPC payloads. Existing queues can still contain messages produced by the old TypeScript handler when the new consumer starts. Use `@std.Json(rename_all: "camelCase")` on Blood structs whose TypeScript shapes use camel case.

## Compare the two shops locally

In the Notation source repository, the `shop-demo` package plans both the TypeScript and Blood shop examples against empty temporary SQLite databases with no cloud credentials:

```sh [Terminal]
pnpm --filter shop-demo run compare
```

Both plans produce the same 33 resources. Differences reflect the target handler build artifacts such as file paths, code hashes, and Lambda runtimes.

## Check the new declarations

From the Blood project directory, run live plans with both reconciler engines against the existing stage. Always pass `--live`; omitting `--live` compares against the local preview file instead of real state.

```sh [Terminal]
notation plan --live --stage dev --config package.blood
notation plan --live --stage dev --config package.blood --engine typescript
```

The second command passes the Blood declaration graph to the TypeScript reconciler. Confirm that `typescript_cli` in `notation.App` resolves to your installed `@notation/cli` executable.

Expect function code and packaging artifacts to change. A Blood Lambda deploys a `bootstrap` executable on `provided.al2023`, and a Blood Worker deploys a JavaScript entry module paired with WebAssembly.

> [!CAUTION]
> **Check for deletions or replacements of persistent data**
>
> A plan full of `+ create` entries for an existing stage usually indicates that the CLI opened a different app name, stage, or state store. Stop and verify those settings before deploying.

## Switch traffic and verify

Deploy once with your chosen engine, verify API endpoints and stored data, and re-run `plan --live` to confirm no unexpected drift remains:

```sh [Terminal]
notation deploy --live --stage dev --config package.blood
notation plan --live --stage dev --config package.blood
```

To roll back to TypeScript, reopen the original project config with the same app name, stage, and state store and run a live plan before deploying. Keep the previous handler source and dependencies until both versions can read messages and stored records written by each other.
