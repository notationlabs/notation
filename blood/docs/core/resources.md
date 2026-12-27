# Resources

The shop has one checkout function. To run it, AWS needs more than the function itself. Open the plan and follow the IDs beginning with `lambda:checkout`.

## Look inside a declaration

Run this in `blood/examples/shop`.

```sh [Terminal]
CLOUDFLARE_ACCOUNT_ID=local notation plan --json > shop-plan.json
node -e 'for (const n of require("./shop-plan.json").nodes) if (n.id.startsWith("lambda:checkout")) console.log(n.id, n.type)'
```

The group includes the function, the archive of its executable, its IAM role and policy, and its log group. Each has its own ID and lifecycle. The group lets you see that these changes belong to checkout.

A deployment record identifies the provider class by type. `aws/lambda/LambdaFunction` and `aws/sqs/Queue` accept different configuration, report different outputs and follow different replacement rules.

## Keep an ID stable

A Lambda gets its default ID from its name. An explicit ID lets you change the handler name without changing the deployed identity.

```blood [infra/shop.blood]
let checkout = runtime.checkout.lambda_with(id: .Some("checkout"))
```

Queue and KV services declare their own IDs in attributes. If you remove `orders` and add `purchases`, the next plan treats the old queue and the new queue as separate resources. Renaming a declaration cannot move its messages.

Removing a resource from your code can delete its data on the next deploy or save in watch mode. Review the [plan](../cli/plan.md) first. [Durable Objects](../providers/cloudflare/durable-objects.md) have deletion protection by default. Cloudflare also refuses to delete a nonempty [R2 bucket or catalog](../providers/cloudflare/r2.md#remove-a-bucket).

## Configuration and outputs

| Value | Example | When you can use it |
| --- | --- | --- |
| Configuration | The checkout timeout | While declaring the app |
| Resolved parameter | The queue URL in checkout's environment | Once the referenced output is known |
| Output | The ARN reported by AWS | After creation or a successful read |
| Credential | A token returned once by a provider | On a write that needs its value |

Pass a [resource output](./outputs-and-contributions.md) to another declaration to record a dependency. Use a [credential](./secrets.md) for a secret and a [physical name](./physical-names.md) when you need to find the actual resource in the provider console.

## Add a provider

Use [`notation.ResourceType`](../authoring/resources.md) for a provider class exported by an installed package. The Blood engine can call that class during a live deploy. The package must remain available for any future cleanup of its records.
