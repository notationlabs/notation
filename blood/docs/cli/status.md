# notation status

`notation status` lists the resources that Notation has deployed to a stage. It reads the [state store](../core/state.md) without calling resource providers. For a Blood app, the CLI builds and runs the declaration to find the app, stage and store. It skips the handler builds.

## Usage

Use `--live` for the saved deployment. Without it, `status` reads the local preview. This example shows the `dev` stage.

```sh [Terminal]
notation status --stage dev --live
```

```text [Terminal]
orders:dev
From the saved state

· aws:api:orders:stage
· aws:lambda:create-order
! aws:lambda:worker
  update didn't finish, and the next deploy continues it
· aws:sqs-queue:orders

4 resources

aws:api:orders:stage: https://a1b2c3.execute-api.eu-west-1.amazonaws.com
```

`!` marks a resource that an earlier deploy didn't finish. The line below it says what the next deploy does about it.

The list shows what Notation saved after the last deploy. If someone changed or deleted a resource outside Notation, `status` doesn't know about it. Run [`notation plan`](./plan.md) to compare your code with what is in the cloud.

`status` doesn't work with `stateless: true`, because those deployments don't save what they create.

## Options

| Flag | Purpose |
| :--- | :--- |
| `--live` | Uses the configured state store instead of the local preview |
| `--json` | Prints one JSON event on each line |
| `--pretty` | Indents each event with `--json`. On its own, leaves text output unchanged |
| `--stage <stage>` | Uses a specific stage instead of `default_stage` |
| `--config <path>` | Selects `package.blood` or a TypeScript config |

## JSON output

With `--json`, `status` prints a `status.resource` event for each resource, and then `status.finished`:

```json [stdout (NDJSON)]
{"version":1,"event":"status.resource","id":"aws:sqs-queue:orders","type":"aws/sqs/Queue","status":"deployed","lastOperation":"create","lastOperationAt":"2026-12-01T12:00:00.000Z","dependsOn":[]}
{"version":1,"event":"status.finished","status":"ok","deploymentId":"orders:dev","resources":1}
```

The `status` of a resource is `deployed`, or `unfinished` if the next deploy still has work to do on it.
