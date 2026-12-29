# Moving to Blood

You can move a deployment in two steps. First keep your TypeScript app and run it with the Blood CLI. Then rewrite the declarations or handlers you want to move. Both engines can still read the same deployment.

**Keep the app name, stage and store together.** A second SQLite file or a new store starts with an empty history. Creating resources there can leave two deployments managing the same cloud account.

You can [keep both languages in the same project](../../blood/docs/core/project-config.md#keep-both-languages-in-the-same-project). Put `package.blood` beside `notation.config.ts` and set `src: "blood"` so the compiler reads the code in `blood/` and skips the symlinks in `node_modules`.

## Try the other engine

If the deployment is from v0.40.0, [upgrade it](./state.md#upgrading-from-v0400) before you compare the engines. Use the same release for both, because an older CLI refuses a stage that a newer one has deployed.

[Install the native CLI](../../blood/docs/cli/overview.md#install) at the same version as your TypeScript packages. Keep Node.js and the matching TypeScript CLI installed. Blood looks in the app and then in parent directories, so a workspace root install works. Here `pnpm exec notation` uses your project's binary and `notation` invokes the native binary.

If you use shared state, [upgrade the coordinator](../cli/state-deploy.md#upgrade-the-runtime) before either plan. From a TypeScript project, save two plans for the same stage.

```sh [Terminal]
pnpm exec notation plan --stage dev --json > typescript-plan.json
notation plan --config notation.config.ts --stage dev --live --json > blood-plan.json
```

The native CLI asks the installed TypeScript CLI for the [graph](../cli/graph.md). Your TypeScript code still computes the parameters, including mapped outputs, and the same credential sources supply the secrets. The native CLI reconciles the graph. A plan can read the deployment and the providers. It does not update them.

Compare resource IDs, types, dependencies and decisions. A value known only after a build can make the preview conditional. Check each proposed replacement before deploying.

### Check your providers

Node.js still evaluates your declarations, builds JavaScript bundles and runs your custom resource types. Blood runs its own implementations of built-in types. If you override an operation or a rule such as `rejectChange`, Blood stops and identifies the class. Use `--engine typescript` to keep the override. [Constructor settings and derived parameters](../../blood/docs/core/moving-from-typescript.md#classes-that-change-a-built-in-type) work with both engines.

Blood can use the app's AWS SDK credentials, including container roles. Keep the same AWS profile or exported keys when comparing plans.

Independent operations can overlap in Node.js. Keep request-specific data local to each call. The engines preserve custom provider fields and explicit `undefined` values in records. When comparing plan JSON, expect undefined object properties to be omitted and undefined array entries to appear as `null`.

## Move a declaration

The shop calls its queue `orders`. It has the resource ID `aws:sqs-queue:orders` in either language.

::code-group

```ts [infra/orders.ts]
import { queue } from "@notation/aws/sqs";
import { Order } from "shared/schema";

export const orders = queue({
  id: "orders",
  schema: Order,
  visibilityTimeout: 60,
});
```

```blood [shared/services.blood]
@derive(notation.aws.Queue)
@notation.aws.Queue(id: "orders")
pub service Orders {
    fn send(order: Order)
}
```

```blood [infra/shop.blood]
let orders = Orders.queue_with(visibility_timeout: .Some(60))
```

::

The declarations refer to the same queue when the app, stage, store and configuration agree. Keep the fields and wire format of the messages too. Existing messages may still be waiting when the new consumer starts.

To compare the entire shop, follow the [local comparison instructions](../../blood/docs/core/moving-from-typescript.md#compare-the-two-shops-locally). Run `pnpm --filter shop-demo run compare` at the repository root. It plans `examples/shop` and `blood/examples/shop` with empty, temporary stores.

## Switch back

Reopen the original project with the same deployment settings. Run `pnpm exec notation plan --stage dev` before deploying. Switching the handler language can change the build artifacts and the Lambda runtime. Check that the queue, API and data stores keep their IDs.

For the full sequence, see [Moving from TypeScript](../../blood/docs/core/moving-from-typescript.md).
