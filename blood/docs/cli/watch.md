# notation watch

`notation watch` monitors your project files and redeploys changes to a target stage whenever you save. In a Blood project built with Notation Deploy, `watch` targets the local preview in `.notation/fake` unless you pass `--live`.

## Usage

Run this command from the project root. It deploys `default_stage` immediately, then waits for edits. Press Ctrl-C once to stop. During a live deploy, let the running cloud calls finish so the CLI can record their results.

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

If neither `--stage` nor `default_stage` is set, `watch` exits after reading the declarations. Passing `--engine typescript` requires `--live`. Stateless apps also require `--live`.

`watch` rejects `--no-compile`, `--concurrency`, `--no-drift-detection`, `--credential`, `--replace`, `--override-loss-protection`, `--yes`, `--approve`, `--verbose`, `--json` and `--pretty`.

## Watch workflow

`watch` combines file watching with repeated deploys so edits apply in sequence without overlapping.

### Initial build

If Blood cannot compile the initial declarations, fix the reported file and restart `notation watch`. Once you see `Watching`, the first deploy starts. After a failed deploy or a later compile error, save a correction to retry.

### Watched files

For a Blood project, `watch` tracks the app directory and every workspace dependency that the app imports. It ignores Git-ignored paths, hidden files and directories, `node_modules`, `dist`, and zip archives. After changing an ignored file such as `.env`, restart `notation watch --live` to apply the change.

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

For a Blood project, the watcher groups edits over 50 ms. If you save edits while a deploy is running, `watch` waits for the active deploy to finish before starting one follow-up deploy with the queued changes.

## Package and config changes

`watch` does not hot-reload package definitions or top-level deployment settings. If `package.blood` changes, `watch` prints `package.blood changed. Restart watch to use the new package.` and exits with code 1. If the app name, stage, state store, or stateless mode changes, `watch` prints `The app, stage or state store changed. Restart watch to deploy the new config.` and exits with code 1.

Stateful watch deploys skip routine drift checks. They still finish pending reads and check [interrupted deletes](../core/recovery.md#interrupted-deletes). Run [`notation plan --live`](./plan.md) to check for drift. Stateless watch deploys inspect the destinations again on each pass.

## Live stages and TypeScript projects

Start a live watcher after provisioning an uninitialized [shared store](./state-deploy.md):

```sh [Terminal]
notation watch --stage dev --live
```

When `--config` points to a TypeScript config file such as `notation.config.ts`, `notation watch` delegates file watching to `@notation/cli` to track bundle inputs and files matching `files.runtime`. On Linux, the watcher now picks up matching files created along with their directory. With the default engine the watcher runs Blood after a successful build. With `--engine typescript` the TypeScript CLI also deploys the app. Stop the watcher before switching engines or starting another build in the same workspace.
