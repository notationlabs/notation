# notation plan

Review the actions a deploy would take. A plan evaluates the declarations and compares them with the selected stage. A live plan can build functions, inspect remote resources and check credential revisions.

## Compare with the right store

From the shop, try a local plan.

```sh [Terminal]
CLOUDFLARE_ACCOUNT_ID=local notation plan
```

For an existing cloud deployment, set the real account and provider credentials, then select the same app, stage and store as the deployment.

```sh [Terminal]
notation plan --stage dev --live
```

A plan cannot create a missing shared store. For a new managed store, run [state deploy](./state-deploy.md) first.

## Read a change

Suppose you give the shop's `orders` queue the option `fifo: .Some(true)`. SQS needs a replacement. The shop passes that setting to the dead-letter queue, so the second queue also needs a replacement. The new queue will have a new ARN and URL.

Look beyond the two queue entries. The role policies refer to the ARN, the producer uses the URL, and the event source mapping connects to the ARN. A value that depends on creation can make a replacement conditional. The engine resolves it again during deploy.

| Mark | Meaning |
| --- | --- |
| `+` | Create |
| `~` | Update in place |
| `+/-` | Create the replacement first |
| `-/+` | Delete the old instance first |
| `±` | Recreate a missing resource |
| `-` | Delete |
| `!` | Keep a resource that cannot be cleaned up |

## Preview an explicit replacement

Use the full resource ID from the plan.

```sh [Terminal]
notation plan --stage dev --live --replace sqs-queue:orders
```

Check the dependents and any data that would be lost. The readable plan gives you a [deploy command](./deploy.md) with the current instance hash. A later deploy checks the hash under the lock.

## Read the plan in a script

Capture the single JSON object on standard output.

```sh [Terminal]
notation plan --stage dev --live --json > plan.json
node -e 'for (const n of require("./plan.json").nodes) if (n.decision !== "noop") console.log(n.decision, n.id)'
```

The [plan schema](../reference/plan-schema.md) includes changes caused by drift, provisional decisions, dependencies, replacements and rotations. The output records a preview. The next deploy computes its own decisions from the current inputs.
