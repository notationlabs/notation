# notation status

`notation status` lists the resources that Notation has deployed to a stage. It reads the list from the [state store](../core/state.md), so it doesn't compile your app or call a cloud provider.

## Usage

Show what is deployed to the `dev` stage:

```sh [Terminal]
@pm.run("notation", "status --stage dev")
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

`status` doesn't work with `state: false`, because those deployments don't save what they create.

## Options

| Flag | Purpose |
| :--- | :--- |
| `--json` | Prints one JSON event on each line |
| `--stage <stage>` | Uses a specific stage instead of `defaultStage` |
| `--config <path>` | Loads a specific config file instead of the nearest `notation.config.ts` |

## JSON output

With `--json`, `status` prints a `status.resource` event for each resource, and then `status.finished`:

```json [stdout (NDJSON)]
{"version":1,"event":"status.resource","id":"aws:sqs-queue:orders","type":"aws/sqs/Queue","status":"deployed","lastOperation":"create","lastOperationAt":"2026-12-01T12:00:00.000Z","dependsOn":[]}
{"version":1,"event":"status.finished","status":"ok","deploymentId":"orders:dev","resources":1}
```

The `status` of a resource is `deployed`, or `unfinished` if the next deploy still has work to do on it.
