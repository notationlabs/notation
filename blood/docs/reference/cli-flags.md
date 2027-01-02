# CLI Flags

`notation` is the native Blood CLI binary for building, planning, deploying, destroying, and inspecting Notation Deploy applications. A companion `sim` binary runs compiled Blood handlers locally without cloud calls.

## Commands

Run `notation new <dir>` from the parent directory. It takes exactly one directory name and no flags. The commands below run in an existing project.

Each stateful command resolves an `<app>:<stage>` deployment from `package.blood` (or `notation.config.ts` when present):

| Command | Description |
| :--- | :--- |
| `notation new <folder>` | Creates a Blood project |
| `notation status` | Lists the resources and URLs in the saved state |
| `notation compile` | Builds the infrastructure program and function artifacts without deploying |
| `notation graph` | Prints the resource graph and answers parameter derivation queries |
| `notation viz` | Prints a Mermaid Live Editor URL for the resource graph |
| `notation watch` | Watches project files and redeploys on each edit |
| `notation dashboard` | Starts the local state viewer via `@notation/cli` |
| `notation plan` | Previews pending creates, updates, replacements, and deletions |
| `notation deploy` | Reconciles resources, taking the deployment lock for stateful apps |
| `notation destroy` | Deletes persisted resources in reverse dependency order |
| `notation state deploy --live` | Provisions or upgrades the managed Cloudflare state store Worker |

For these project commands, flags can come before or after the command. Value flags accept either a space or `=` between the flag and its value, and `notation --help` or `notation -h` (or `notation help`) prints the command summary.

## Shared flags

Shared flags apply across multiple commands:

| Flag | Description |
| :--- | :--- |
| `--config <path>` | Loads an explicit `package.blood` or TypeScript config file |
| `--stage <name>` | Sets the target deployment stage |
| `--live` | Uses configured state storage and real cloud provider APIs |
| `--engine <name>` | Selects `blood` or `typescript` as the reconciler engine |
| `--json` | Forces machine-readable JSON output on `stdout` |
| `--pretty` | Indents the JSON events printed by `--json` |

`--config` selects the project directory containing the named file. A path ending in a file named `package.blood`, including `./package.blood`, selects a Blood project. Other filenames select a TypeScript config. Without `--config`, Deploy searches upward for `notation.config.ts` or `package.blood`, stopping at a directory with `package.json`, and prefers TypeScript when both exist in the same directory.

`--stage` must satisfy name-safety rules: `1` to `32` characters from `a-z`, `0-9`, and `-` with no leading, trailing, or consecutive `--`. When omitted, Deploy uses `default_stage` from `notation.App` and fails if empty.

`--live` enables real provider calls. Without `--live`, Blood apps run against a local simulated state file at `.notation/fake/<app>--<stage>.json` and print a notice that no cloud calls were made. Credential sources, installed TypeScript provider classes, `state deploy`, stateless deployments, and TypeScript config apps require `--live`.

`--engine` defaults to `blood`. `--engine typescript` requires `--live` with `plan`, `deploy`, `destroy`, or `watch`, and delegates reconciliation to the installed `@notation/cli` executable.

`--json` and `--pretty` apply to `plan`, `deploy`, `destroy`, `status` and `state deploy`. On its own, `--pretty` leaves the text output unchanged. Use `--help` for command help or `--version` for the CLI version.

## Per-command flags

Command-specific flags control builds, drift reads, replacements, loss protection, credential injection, and parallelism:

| Flag | Description |
| :--- | :--- |
| `--approve <code>` | Approves the list printed by an earlier `deploy` or `destroy`. A different list needs a new code |
| `--yes` | Approves all deletions during `deploy` or `destroy`. Class restrictions still apply |
| `--verbose` | Shows unchanged resources during `deploy` |
| `--no-compile` | Reuses the previous build instead of recompiling |
| `--no-drift-detection` | Skips the live reads that look for changes made outside Notation |
| `--replace <target>` | Forces replacement of a recorded resource instance |
| `--override-loss-protection <id>` | Bypasses loss-protection guards for an explicitly replaced resource |
| `--credential <target>` | Supplies a non-rotatable credential from an environment variable |
| `--concurrency <count>` | Sets the maximum simultaneous resource operations |
| `--confirm-target <account>/<region>` | Confirms where AWS resources are when the state doesn't say it (see [Account and region of a stage](../providers/aws/overview.md#account-and-region-of-a-stage)) |

`--no-compile` works on `graph` and `deploy --live`.

`--no-drift-detection` works only on `deploy`. Dry runs and `watch` skip drift checks automatically. New resources, parameter updates, and credential sources still run.

`--concurrency` works on `deploy` and `destroy`, requires a positive integer of at least `1`, and defaults to `10`.

`--replace` is repeatable on `plan` and `deploy`. It fails when the resource ID is absent from code or state, is a credential source, or has an unfinished `creating` record. On `deploy`, every `--replace` target requires an `@<hash>` suffix.

`--override-loss-protection` is repeatable on `plan` and `deploy`. Every `<id>` must also appear in `--replace` on the same command.

`--credential` is repeatable on `plan --live` and `deploy --live`. Pass the variable name on the command line. Plan checks the target. Deploy reads the secret from the environment. It fails when the resource is also named by `--replace`, when no active provider accepts `--credential`, or when the instance hash does not match state.

## Execution mode behavior

App configuration and `--live` determine which commands and flags are permitted:

| Mode | Command and flag rules |
| :--- | :--- |
| Local fake preview | Omits `--live` on Blood apps; writes `.notation/fake/<app>--<stage>.json` |
| Local SQLite | Uses `NOTATION_DATABASE_PATH` or `.notation/workflows.db` with `--live` |
| Shared remote state | Blood connects to `SharedState.url` with `curl` and reads the token from the configured source |
| Stateless app | Allows only `compile`, `graph`, `viz`, `deploy --live`, and `watch --live` |
| TypeScript app | Requires `--live` for all commands except `compile`, `graph`, and `viz` |

Managed remote stores with an empty `url` require running `notation state deploy --live` before `status`, `destroy` or `watch`. A live plan can look up the store by name. On an interactive terminal outside CI, `deploy --live` prompts before creating or connecting to an unpinned managed store.

Stateless apps reject `--credential`, `--replace`, `--override-loss-protection`, `--no-drift-detection`, and `--concurrency`.

## Target string syntax

The CLI splits `--<flag>=<value>` once at the first `=` for `--approve`, `--engine`, `--config`, `--stage`, `--concurrency`, `--credential`, `--replace`, and `--override-loss-protection` so the `=` inside `--credential` stays intact.

### Instance hashes

An instance hash is the first `8` lowercase hexadecimal characters of `SHA-256` over the JSON array of the deployment ID and sorted `[primaryKeyName, value]` pairs. Uppercase hex characters in flag values are normalized to lowercase. `notation plan` accepts optional `@<hash>` suffixes and prints a ready-to-run `notation deploy` command containing resolved hashes; `notation deploy` requires `@<hash>` before building or locking state.

### Replace targets

`--replace` splits at the last `@` when the suffix after index `0` is exactly `8` hexadecimal characters:

```text [Target format]
--replace <id>          (valid on plan)
--replace <id>@<hash>   (required on deploy)
```

If there is no `@` after index `0` or the suffix is not `8` hex characters, the entire string is treated as `<id>`. Supplying a malformed hex suffix for an existing resource fails validation during override checking.

### Loss-protection targets

`--override-loss-protection` accepts a bare resource `<id>` without an `@<hash>` suffix:

```text [Target format]
--override-loss-protection <id>
```

### Credential targets

`--credential` parses from right to left at the last `=`, the last `@` after the last `.`, and the last `.`:

```text [Target format]
--credential <id>.<name>=<ENV_VAR>          (valid on plan --live)
--credential <id>.<name>@<hash>=<ENV_VAR>   (required on deploy --live)
```

Resource IDs may contain dots. Pass the environment variable name, not the secret value.

## Output

Output is text unless you pass `--json`:

| Output | `stdout` | `stderr` |
| :--- | :--- | :--- |
| Text | Progress and results | Errors and warnings |
| `--json` on `plan`, `deploy`, `destroy`, and `status` | One JSON event on each line | Everything else |
| `--json` on `state deploy` | One `{ "url": "https://…" }` object | Everything else |

`--json --pretty` indents each event over multiple lines. The graph command always writes protocol messages to stdout and diagnostics to stderr.

Text has colours in a terminal. Set `NO_COLOR` to turn them off. In a terminal, the rows of the resources that Notation is working on also update in place.

Notation asks questions only when `stdin` and `stdout` are both terminals. It never asks in CI, or when it finds an environment variable that a coding agent sets, such as `CLAUDECODE` or `CODEX_SANDBOX`.

The CLI ignores `SIGPIPE`, so a closed log reader does not interrupt a process between a cloud write and its state record update.

## Exit codes

| Code | Meaning |
| :--- | :--- |
| `0` | The command worked |
| `1` | The command failed, and may have changed something |
| `2` | The command stopped before it changed anything, for example because of an invalid flag, an error in your code, or a failed login |
| `3` | The command needs approval, and changed nothing |
| `130` | Live deploy, destroy or watch interrupted by `SIGINT` (Ctrl-C) |
| `143` | Live deploy, destroy or watch interrupted by `SIGTERM` |

`notation plan` exits with `0` when there are changes to deploy. `notation watch` exits with `1` if `package.blood` or the deployment settings change, after a deploy that is running has finished.

## Symbols

| Symbol | Meaning |
| :--- | :--- |
| `+` | Create |
| `~` | Update, or a new value of a credential |
| `±` | Replace |
| `-` | Delete |
| `·` | Unchanged |
| `○` | In progress |
| `!` | A warning, a resource that is left in place, or one that has been waiting for more than 15 seconds |
| `✗` | Failed |
| `–` | Not run, because a resource that it needs failed |
| `✓` | The command worked |

## NDJSON event types

With `--json`, `plan`, `deploy`, `destroy` and `status` print one event on each line. The events whose name starts with `reconciler.` have these types:

```ts [Protocol types]
export const EVENT_STREAM_VERSION = 1 as const;

export type WireReconcilerEvent = ReconcilerEvent & {
  version: typeof EVENT_STREAM_VERSION;
};
```

Each event has `version: 1` and an `event` name. The `reconciler.` events also have a `level` (`"info" | "warn" | "error"`), the time in `at`, and the `group` of the resource, if it has one.

| Event | Description |
| :--- | :--- |
| `plan.resource` | One resource of a plan (see [Plan Schema](./plan-schema.md)) |
| `plan.finished` | The result of `plan`, always its last event |
| `status.resource` | One resource that is deployed |
| `status.finished` | The result of `status`, always its last event |
| `approval.required` | What a `deploy` or `destroy` would delete, with the `code` and the `command` that approve it. The run doesn't start |
| `reconciler.run.started` | A deploy or destroy starts, with the `total` number of resources |
| `reconciler.operation.waiting` | Notation waits and tries again. `message` says what it waits for, `cause` is the provider's answer, and `advice` is what you can check |
| `reconciler.resource.finished` | What happened to a resource |
| `reconciler.run.finished` | The result of a deploy or destroy, with the counts, the `urls` and every resource. Always the last event of a run |
| `reconciler.state.renaming` | The first deploy or destroy after an upgrade gives the resources in state their new IDs |
| `reconciler.operation.lifecycle` | Tracks `create`, `read`, `update`, `delete`, `rotate`, and `load` steps |
| `reconciler.deploy.decision` | Reports the planned decision and replace order for a resource |
| `reconciler.drift.detected` | Emits the live `diff` record for a drifted resource |
| `reconciler.hold.waiting` | Warns that `executionId` is waiting on `holderExecutionId` |
| `reconciler.orphan-deletion.skipped` | Warns when an unregistered orphan and `keptDependencies` are skipped |
| `reconciler.provider.load-failed` | Warns when loading a `provider` package fails |
| `reconciler.source.warning` | Forwards a warning `message` from a credential source |
| `reconciler.create.repeated` | Warns that deploy creates a resource again over an unfinished create that it can't look up, which may have left a resource with no record |
| `reconciler.credential.not-renewed` | Warns that a resource which the deploy didn't finish still has a credential that the deploy replaced |
| `reconciler.read.invalid-value` | Warns when a provider read returns an invalid field value |
| `reconciler.source.notice` | Prints an informational message from a credential source |

Lifecycle events include `operation`, `status` (`"start" | "success" | "error" | "skip" | "dry-run"`), `resourceId`, `resourceType`, and optional `reason` (`"taken-over" | "dependency-replaced" | "retired" | "read-not-implemented" | "not-created" | "key-unknown" | "passed"`), `replacedDependency`, `credential`, `errorName`, and `errorMessage`. Decision events include `resourceId`, `resourceType`, `decision` (`"create" | "update" | "replace" | "drift-update" | "drift-replace" | "drift-recreate" | "noop"`), optional `replaceFields`, `replaceOrder` (`"create-first" | "delete-first"`), and `placeholder: true`.

### Results

`reconciler.resource.finished` has these fields:

| Field | Description |
| :--- | :--- |
| `resourceId`, `resourceType`, `group` | The resource |
| `outcome` | `created`, `updated`, `replaced`, `deleted`, `unchanged`, `kept`, `failed`, `not-run`, or `needs-approval` |
| `action` | `create`, `update`, `replace` or `delete`, if there was something to do |
| `durationMs` | How long it took |
| `error` | For `failed`: the `message`, the `call` to the provider, and the `cause` and `advice` of the last wait |
| `declaredAt` | For `failed`: where your code declares the resource |
| `exists` | For `failed`: whether the resource exists |
| `oldCopy` | For a failed replace: whether the old copy is `kept` or `deleted` |
| `needs` | For `not-run`: the IDs of the resources that it needs |
| `deletes`, `replace` | For `needs-approval`: the data that a replace would delete, and the value to pass to `--replace` |

`reconciler.run.finished` has `workflow`, `status` (`"ok" | "failed"`), `durationMs`, a count for each outcome, `urls` by resource ID, and the results above in `resources`. If the run failed before it reached a resource, `error.message` says why.

## Simulator binary

The standalone `sim` executable runs compiled Blood handlers locally and replays downstream queue and event deliveries.

### Simulator invocations

| Invocation | Description |
| :--- | :--- |
| `sim <method> <path> [body]` | Sends an HTTP request to the app's API |
| `sim <function> <body>` | Runs a standalone function handler |
| `sim rpc:<worker>:<method> <args>` | Calls a Worker RPC method with a JSON argument array |
| `sim rpc:object:<namespace>:<name>:<method> <args>` | Calls a Durable Object RPC method |
| `sim tail:<worker> <events>` | Delivers a JSON array of trace events to a tail handler |
| `sim event <bus> <event>` | Publishes a JSON event to a bus and runs matching rules |
| `sim tick <schedule> [time]` | Triggers a schedule at an RFC 3339 timestamp |

### Simulator flags

| Flag | Description |
| :--- | :--- |
| `--header 'Name: value'` | Adds a request header |
| `-H 'Name: value'` | Short alias for `--header` |
| `--claims '<JSON>'` | Supplies decoded authorizer claims without verifying a JWT |
| `--base64` | Marks the request body as base64-encoded |
| `--stage <name>` | Selects the deployment stage |
| `--api <id>` | Selects which API receives an HTTP request |

`--header`, `-H`, `--claims`, and `--base64` are rejected for `tick` and `event` invocations. `--api` requires an HTTP method and a path starting with `/`, and may appear only once.

### Simulator exit codes

| Code | Meaning |
| :--- | :--- |
| `0` | Simulation completed |
| `1` | Runtime failure or invalid `--api` usage |
| `2` | Usage error, unauthorized request, or forbidden request |
