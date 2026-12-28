# notation watch

`notation watch` monitors your project files and redeploys changes to a target stage whenever you save. In a Blood project built with Notation Deploy, `watch` targets the local preview in `.notation/fake` unless you pass `--live`.

## Usage

Start watch mode for `default_stage` from your project root:

```sh [Terminal]
notation watch
```

Pass `--stage` or `--config` to target a non-default stage or project file:

```sh [Terminal]
notation watch --stage dev
notation watch --config package.blood --stage dev
```

## Options

| Option | Behavior |
| :--- | :--- |
| `--config <path>` | Load a specific `package.blood` or TypeScript config file |
| `--stage <name>` | Deploy changes to the named stage |
| `--live` | Apply changes to real cloud providers and configured state |
| `--engine <name>` | Select `blood` or `typescript` as the reconciler |

If neither `--stage` nor `default_stage` is set, `watch` exits with an error before building. Passing `--engine typescript` requires `--live`. Stateless apps also require `--live`.

`watch` rejects `--no-compile`, `--concurrency`, `--no-drift-detection`, `--credential`, `--replace`, `--override-loss-protection`, `--yes`, `--approve`, `--verbose`, `--json` and `--pretty`.

## Watch workflow

`watch` combines file watching with repeated deploys so edits apply in sequence without overlapping.

### Initial build

When `watch` starts, it resolves your declarations and runs an initial deploy. If a build or deploy fails, `watch` prints the error and keeps running until the next saved change triggers another attempt.

### Watched files

For a Blood project, `watch` tracks the app directory and every workspace dependency that the app imports. It ignores Git-ignored paths, hidden files and directories, `node_modules`, `dist`, and zip archives.

### Removed resources

Each deploy starts with the time and the files you saved. When an edit would delete data, `watch` skips the whole deploy and keeps watching.

```text [Terminal]
12:20:31  infra/orders.blood
✗ Not deployed, because it would delete data
  - aws:sqs-queue:orders  and its messages

To review and approve it, run this in another terminal:
  notation deploy --stage dev --live
```

Run that command to review the changes, or put the queue back and save again. Removing a resource whose data can be rebuilt from code can still delete it immediately, so use an isolated development stage.

### Coalesced edits

File changes are coalesced over a 200 ms window. If you save edits while a deploy is running, `watch` waits for the active deploy to finish before starting one follow-up deploy with the queued changes.

## Package and config changes

`watch` does not hot-reload package definitions or top-level deployment settings. If `package.blood` changes, `watch` prints `package.blood changed. Restart watch to use the new package.` and exits with code 1. If the app name, stage, state store, or stateless mode changes, `watch` prints `The app, stage or state store changed. Restart watch to deploy the new config.` and exits with code 1.

## Watch deploy behavior

Each deploy triggered by `watch` differs from [`notation deploy`](./deploy.md) in the following ways:

| Aspect | Behavior |
| :--- | :--- |
| Default target | Writes local preview records under `.notation/fake` without cloud calls |
| Drift detection | Skips live reads of unchanged resources during watch deploys |
| Compilation | Rebuilds declarations and function artifacts on each deploy |
| Error handling | Logs deploy errors and stays active for subsequent edits |

Run a live [`notation plan`](./plan.md) separately when you need to compare a stage against real provider drift.

## Live stages and TypeScript projects

Start a live watcher after provisioning an uninitialized [shared store](./state-deploy.md):

```sh [Terminal]
notation watch --stage dev --live
```

When `--config` points to a TypeScript config file such as `notation.config.ts`, `notation watch` delegates file watching to `@notation/cli` so the TypeScript compiler tracks bundle inputs and runs the Blood CLI after each successful build. Stop the watcher before switching engines or starting another build in the same workspace.
