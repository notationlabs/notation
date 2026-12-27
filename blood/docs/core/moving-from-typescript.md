# Moving from TypeScript

An existing deployment can keep its state, names and cloud resources through a change of language. The CLI finds the deployment by its **store, app name and stage**. Inside the deployment, each resource has an ID and type. Keep all of these stable while you move.

## Start with the original app

Build the [native CLI](./quickstart.md) and keep the matching `@notation/cli` and providers installed for the project. Run both plans from the TypeScript project root.

```sh [Terminal]
pnpm exec notation plan --stage dev --json > old-plan.json
notation plan --live --config notation.config.ts --stage dev --json > new-plan.json
```

Here `pnpm exec notation` runs the installed TypeScript CLI. The second command runs the Blood binary on your path. Blood asks the TypeScript process for a graph and for the parameters it computes when an output becomes known. This lets you check the engine before porting the declarations.

You can [keep both declarations in the same project](./project-config.md#keep-both-languages-in-the-same-project). If you use SQLite and the two projects have different roots, set `NOTATION_DATABASE_PATH` to the **absolute path of the original database** for both. For shared state, use the existing HTTPS origin and original token. Stop any watch process before switching writers.

## Keep the identity of each resource

The TypeScript shop lives in `examples/shop` and the Blood shop in `blood/examples/shop`. Both use the app name `shop` and default to the `dev` stage. Compare how they declare the routes.

::code-group

```ts [infra/shop.ts]
const shopApi = api({ id: "shop" });
const routes = router(shopApi);
routes.get("/prices/{item}", () => price);
routes.post("/orders", () => checkout);
```

```blood [infra/shop.blood]
let api = aws.api(id: "shop")
api.get("/prices/{item}", runtime.price.lambda())
api.post("/orders", runtime.checkout.lambda())
```

::

The Lambda ID comes from the function's name. If you rename the Blood function to `take_order`, use `take_order.lambda_with(id: .Some("checkout"))` to preserve the ID. The API ID and the method and path of each route matter too.

| Identity in the shop | Where it comes from |
| --- | --- |
| `api:shop` | `aws.api(id: "shop")` |
| `lambda:checkout` | `runtime.checkout.lambda()` |
| `sqs-queue:orders` | `@aws.Queue(id: "orders")` |
| `worker:views-count` | `runtime.views.count.worker(options)` |
| `view-counts` | `@cloudflare.Kv(id: "view-counts")` |

Compare the JSON shapes of messages, KV values and method arguments. An existing queue can still contain messages written by the old producer. Use `@std.Json(rename_all: "camelCase")` where the TypeScript representation uses camel case.

## Compare the two shops locally

Build the native CLI in `blood/.out` and the TypeScript packages as in the [quickstart](./quickstart.md). Install the [Lambda and Worker build tools](../cli/compile.md). From the repository root, run the comparison.

```sh [Terminal]
pnpm --filter shop-demo run compare
```

The command builds both shops and plans the `compare` stage with two empty, temporary SQLite databases. It needs no cloud credentials. Both plans should contain the same 33 resources. The handler builds account for differences such as file paths, code hashes and Lambda runtimes.

## Check the new declarations

From the Blood project, run a real plan against the same stage. `--live` matters here. Without it the native CLI compares with its local preview.

```sh [Terminal]
notation plan --live --stage dev --config package.blood
notation plan --live --stage dev --config package.blood --engine typescript
```

Both commands use the Blood declarations. The second hands them to the TypeScript reconciler. Check `typescript_cli` and keep the app's provider packages resolvable from the package directory.

Expect function code and the local files that package it to change. A native Lambda uses a `bootstrap` executable. A Blood Worker has a JavaScript entry module and a WebAssembly module. **Investigate any deletion or replacement of persistent data before continuing.** A plan full of creates for an existing stage usually means the CLI opened a different deployment.

## Switch traffic and check the result

Deploy once with the chosen engine. Check the same API requests and the same queue and storage data as before. Run a second plan and confirm the changes settled.

```sh [Terminal]
notation deploy --live --stage dev --config package.blood
notation plan --live --stage dev --config package.blood
```

To return to TypeScript, restore the original declaration project and plan against the same store. Some plans report that an unknown field may force replacement until the function files have been built. Review the resulting deployment events. Keep the original code and dependencies until the old and new handlers can read everything either one has written.

See the [TypeScript migration guide](../../../docs/core/moving-to-blood.md) for the other side of the switch.
