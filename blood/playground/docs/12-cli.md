# CLI

Run the CLI from the app folder or a subfolder. It stops at the nearest package. If the folder contains both `notation.config.ts` and `package.blood`, it runs the TypeScript app. Use `--config package.blood` to run the Blood app, or pass a path such as `--config ../orders/preview.ts` for a different TypeScript config.

| Command | What it does |
|---|---|
| `notation compile` | Builds the app without deploying it |
| `notation graph` | Prints the resource graph and answers requests for params |
| `notation viz` | Prints a link to a Mermaid diagram of the resources and their dependencies |
| `notation watch` | Deploys the app, then redeploys when you edit it |
| `notation dashboard` | Shows the stage in a local dashboard |
| `notation plan` | Shows what deploy will change |
| `notation deploy` | Creates, updates and deletes resources to match the code |
| `notation destroy` | Deletes every resource in the stage |
| `notation state deploy --live` | Provisions or upgrades the [shared store](/docs/config) declared by the app |

`--stage prod` and `--stage=prod` both select the production stage. Options with values accept either form.

The CLI prints readable text on a terminal and in CI. When you pipe or redirect stdout, you get JSON unless `CI` is set to a value other than `false`, `0` or the empty string. Use `--pretty` or `--json` to choose the format explicitly. `plan --json` prints the plan as a single object. `deploy --json` and `destroy --json` print one event per line. Build messages go to stderr.

`viz` puts the diagram in the link. The link contains resource types, IDs and group names, so check those before sharing it. The command doesn't open a browser.

## Graph

`notation graph` writes the app, stage, store location and dependencies as one line of JSON. To see only that line, close the input.

```sh
notation graph </dev/null
```

For a stateful app you can ask for a resource's params. Send one request per line. Give the outputs you know, keyed by resource ID.

```sh
echo '{"id":"sqs-queue:orders","outputs":{}}' | notation graph --no-compile
```

The second line has the queue's params. A value that depends on a missing output is `{"$unknown":"after-apply"}`. Use `--no-compile` after `notation compile` to reuse the build. Both [front ends](/docs/typescript) speak the same protocol.

## Plan

`plan` compares the code with what is deployed. Say that the shop is deployed, and you make its queue FIFO:

```blood
let orders = Orders.queue_with(fifo: .Some(true), visibility_timeout: .Some(60))
```

```text
$ notation plan
Planning shop:dev

+/- replace aws/sqs/Queue sqs-queue:orders-failed (create, then delete)
    FifoQueue forces replacement
+/- replace aws/sqs/Queue sqs-queue:orders (create, then delete)
    FifoQueue forces replacement
~ update aws/lambda/LambdaRolePolicy lambda:ship:role-policy
~ update aws/lambda/LambdaRolePolicy lambda:checkout:role-policy
~ update aws/lambda/LambdaFunction lambda:checkout
-/+ replace aws/lambda/LambdaEventSourceMapping sqs-mapping:orders:ship (delete, then create)
    EventSourceArn unknown, may force replacement

Plan: 0 to create, 3 to update, 3 to replace, 0 to recreate, 0 to delete, 27 unchanged.
```

SQS can't turn an existing queue into a FIFO queue, so it is replaced. Its dead-letter queue must be FIFO too, so [`consume`](/docs/blocks) passes the option on, and that queue is also replaced. The other resources refer to the ARN or the URL of `orders`, and the new queue has new ones.

| Symbol | Meaning |
|---|---|
| `+` | Creates the resource |
| `~` | Updates it |
| `+/-` | Creates its replacement, then deletes it |
| `-/+` | Deletes it, then creates its replacement |
| `±` | Recreates a missing resource with its original name |
| `-` | Deletes it, because it is no longer in the code |
| `!` | Keeps it because this engine lacks a provider for it or one of its dependents |

[The playground](/) draws the same plan.

## Deploy

`deploy` and `destroy` make no cloud calls unless you add `--live`. The preview assumes each provider call succeeds and saves the result in `.notation/fake`. The playground's Deploy button uses this preview. Its Cloudflare account is always `playground`, even if you switch profiles in your shell.

To clear just the local deployment, run `notation destroy`. The playground command `reset` also discards your edits and the simulator's stored data.

This deploys an app to AWS and Cloudflare:

```sh
export AWS_REGION=eu-west-2 AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...
export CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=...
notation deploy --live
```

You can also use an AWS profile.

```sh
AWS_REGION=eu-west-2 AWS_PROFILE=staging notation deploy --live
```

An explicit `AWS_PROFILE` takes precedence over exported keys. For profiles, including the default when neither key is set, the Blood client runs [`aws configure export-credentials`](https://docs.aws.amazon.com/cli/latest/reference/configure/export-credentials.html) on its first AWS request. Sign in with the AWS CLI before you deploy. The client keeps the session in memory and renews it near expiry. For temporary keys supplied directly, export `AWS_SESSION_TOKEN` with the key pair.

By default the CLI saves the deployment in `.notation/workflows.db`, or in the file that `NOTATION_DATABASE_PATH` names. Keep this file, because `notation` finds your resources with it. Both CLIs also support [shared state](/docs/config). Use the same store when you [switch between the two](/docs/typescript).

If the cloud accepts a create or an update but the CLI can't read its outputs, state keeps the resource's key. The next deploy can finish the read with either engine, even with `--no-drift-detection`.

Both engines change up to 10 resources at once. Use `--concurrency 4` on deploy or destroy to lower that limit. If a queue fails to deploy, the function that needs it waits for the next deploy. Independent resources can still finish. During destroy the order reverses. If a mapping fails to delete, its queue stays in place.

If you remove a resource and its provider together, plan can show `keep-orphan`. Deploy and destroy name the resource and the dependencies they left in place. To finish the cleanup, run with the provider that created the resource. A credential source can always be forgotten because removing its record leaves the secret alone.

## Choosing the engine

`--engine typescript` on a live `plan`, `deploy`, `destroy` or `watch` runs the original reconciler. You can do that with [either front end](/docs/typescript).

## Replacing a resource

To replace a resource even when its code hasn't changed, plan the replacement first.

```sh
notation plan --live --replace sqs-queue:orders
```

The readable plan shows the resources that depend on the queue and prints a deploy command. It includes a short hash, such as `--replace sqs-queue:orders@6df051bc`. Use the command from your plan. Deploy checks the hash while it holds the lock. If someone has replaced the queue since you made the plan, deploy stops.

Sometimes the provider needs a dependent deleted first. For instance, replacing an integration can require deleting a route and creating it again. The route's `replacedDependency` in the JSON plan names the resource that caused the replacement. Deploy checks the whole group for data loss before deleting any member.

When a provider can break references by deleting a resource, look for `brokenDependents` in the plan. It lists the resources whose references may stop working until deploy updates them.

You can give `--replace` more than once. Replacing a KV namespace, R2 bucket, Vectorize index, Workflow, Artifacts namespace or Git repository also requires `--override-loss-protection <id>` for that resource. The override only applies to a replacement you request explicitly. Replacing an Artifacts namespace also deletes the managed repositories in it. Name each repository in both flags to consent to losing its commits, branches and tags.

## Supplying a credential

Some providers return a credential once and have no operation to renew it. To give that credential to a new consumer, issue a value at the provider and put it in an environment variable. For example, if resource `author` issues `apiKey`, run

```sh
notation plan --live --credential author.apiKey=AUTHOR_KEY
```

Use the deploy command from the plan. It includes the current instance hash, just like `--replace`. Deploy reads `AUTHOR_KEY` and updates every consumer of the key. State holds its version. The value stays out of the command line and database.

Both engines accept `--credential` for a TypeScript provider without a rotate operation. Use it once per credential. If you replace the producer instead, its create operation issues a fresh value.

## Building functions

`notation compile`, `plan --live` and `deploy --live` build the functions in `.notation/build`. Install [Zig](https://ziglang.org) to link the Linux programs for Lambda and `wasm-ld` to link the WebAssembly modules for Workers. Add the folder for the generated programs to `workspace.blood`:

```blood
Workspace {
    members: ["packages/*", "examples/*", "examples/shop/.notation/*"]
}
```

To try the shop's compiled Workers locally, install the repo's packages with `pnpm install`, then run this in `blood/examples/shop`:

```sh
CLOUDFLARE_ACCOUNT_ID=local notation compile
node workers.mjs
```

The script uses [workerd](https://github.com/cloudflare/workerd) and a local KV namespace. It needs no cloud credentials.

Use `notation deploy --live --no-compile` to deploy the last build. The CLI runs the compiled infra program with the requested stage and reads the function code from the build folder. It stops if a required file is missing. You can compile once and deploy the same code to two stages.

## Watching an app

`notation watch` uses the fake cloud. Use `notation watch --live --stage dev` to deploy to a real stage as you edit. Watch skips drift detection. It finishes each deploy before starting another, even if you save a file while it's running.

For a Blood app it watches the package and its workspace dependencies. For a TypeScript app it uses the TypeScript compiler's watcher and runs Blood on the rebuilt bundles. Restart watch after changing the config.

## Dashboard

Run `notation dashboard` and open [localhost:6682](http://localhost:6682). In another terminal run `notation deploy`. The dashboard shows each resource as the CLI records it. Add `--live` to both commands to see the actual deployment.

The dashboard comes from [the TypeScript CLI](/docs/config). In this repo, build it with `pnpm turbo build --filter=@notation/cli...` before starting the dashboard.

## Recovery

If a deploy stops, run it again. It looks for the resource that it was making, and continues from there.

A replacement can leave two instances of the same resource while its dependents move to the new one. The plan calls the old one `delete-retired`. If a provider refuses to delete it, deploy names the dependents to check and still tries the other retired instances. It records each successful delete.

Destroy also tries the current instance. If that succeeds while older instances remain, the oldest survivor becomes current in state. You can retry with either engine. If you deploy instead, the engine reapplies every setting it can update because an interrupted update may have changed the surviving instance.

`plan --live` and `deploy --live` read the resources that didn't change in the code. If someone changes a queue's visibility timeout in the AWS console, the plan shows `drift-update`. If they delete the queue, it shows `drift-recreate`. Deploy puts the queue back. It can't recover deleted messages.

Use `deploy --live --no-drift-detection` to skip those reads for one deploy.
