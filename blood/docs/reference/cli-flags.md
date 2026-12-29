# CLI Flags

`notation` is the native Blood CLI binary for building, planning, deploying, destroying, and inspecting Notation Deploy applications. A companion `sim` binary runs compiled Blood handlers locally without cloud calls.

## Commands

Run `notation new <dir>` from the parent directory. It takes exactly one directory name and no flags. The commands below run in an existing project.

| Command | Description |
| :--- | :--- |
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
| `--pretty` | Forces human-readable terminal formatting |

`--config` selects the project directory containing the named file. A path ending in a file named `package.blood`, including `./package.blood`, selects a Blood project. Other filenames select a TypeScript config. Without `--config`, Deploy searches upward for `notation.config.ts` or `package.blood`, stopping at a directory with `package.json`, and prefers TypeScript when both exist in the same directory.

`--stage` must satisfy name-safety rules: `1` to `32` characters from `a-z`, `0-9`, and `-` with no leading, trailing, or consecutive `--`. When omitted, Deploy uses `default_stage` from `notation.App` and fails if empty.

`--live` enables real provider calls. Without `--live`, Blood apps run against a local simulated state file at `.notation/fake/<app>--<stage>.json` and print a notice that no cloud calls were made. Credential sources, installed TypeScript provider classes, `state deploy`, stateless deployments, and TypeScript config apps require `--live`.

`--engine` defaults to `blood`. `--engine typescript` requires `--live` with `plan`, `deploy`, `destroy`, or `watch`, and delegates reconciliation to the installed `@notation/cli` executable.

`--json` and `--pretty` apply to `plan`, `deploy`, `destroy`, and `state deploy` and cannot be combined.

## Per-command flags

Command-specific flags control builds, drift reads, replacements, loss protection, credential injection, and parallelism:

| Flag | Description |
| :--- | :--- |
| `--no-compile` | Reuses the previous build instead of recompiling |
| `--no-drift-detection` | Skips live drift reads on unchanged resources |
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

Managed remote stores with an empty `url` require running `notation state deploy --live` before `plan --live`, `destroy --live`, or `watch --live`. On an interactive terminal outside CI, `deploy --live` in pretty mode prompts before creating or connecting to an unpinned managed store.

Stateless apps reject `--credential`, `--replace`, `--override-loss-protection`, `--no-drift-detection`, and `--concurrency`.

## Target string syntax

The CLI splits `--<flag>=<value>` once at the first `=` for `--engine`, `--config`, `--stage`, `--concurrency`, `--credential`, `--replace`, and `--override-loss-protection` so the `=` inside `--credential` stays intact.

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

## Output mode selection

When neither `--json` nor `--pretty` is passed, `plan`, `deploy`, `destroy`, and `state deploy` choose an output mode from `stdout` TTY state and `CI`:

| Condition | Selected mode |
| :--- | :--- |
| Flag `--json` | `json` |
| Flag `--pretty` | `pretty` |
| TTY or active `CI` | `pretty` |
| Non-TTY without `CI` | `json` |

`CI` is active for any value other than `""`, `"false"`, or `"0"`. When non-TTY, non-CI output falls back to `json` on the Blood engine, Deploy writes `"stdout is not a terminal, so the output is JSON. Pass --pretty for readable output."` to `stderr`.

## Stream routing

Deploy separates structured output from diagnostics across `stdout` and `stderr`:

| Mode | Routing |
| :--- | :--- |
| Pretty mode | Plan summaries and progress events go to `stdout`. Build logs, source notices and warnings go to `stderr` |
| JSON deploy and destroy | `version: 1` NDJSON events, including warnings, go to `stdout`. Banners and build logs go to `stderr` |
| JSON plan | Single `Plan` JSON object goes to `stdout`; build logs and warnings go to `stderr` |
| JSON state deploy | Verifies the serving version and token, then prints `{ "url": "https://…" }` on `stdout` |
| Graph mode | Protocol JSON messages go to `stdout`; diagnostics go to `stderr` |

The CLI ignores `SIGPIPE` so a closed log reader does not interrupt a process between a cloud write and its state record update.

## Exit codes

| Code | Meaning |
| :--- | :--- |
| `0` | Command completed without error |
| `1` | Build failure, plan error, override rejection, lock conflict, or provider error |
| `2` | Invalid flag, missing flag value, conflicting options, or unknown command |
| `130` | Live deploy, destroy or watch interrupted by `SIGINT` (Ctrl-C) |
| `143` | Live deploy, destroy or watch interrupted by `SIGTERM` |

`notation plan` exits `0` when changes are pending. Usage errors print the offending message and command summary to `stderr` before exiting `2`.

## Pretty symbols

Pretty output uses single-character prefixes for plan summaries and live deployment events.

### Plan summary symbols

`notation plan` prints each changed node with one of these prefixes:

| Symbol | Meaning |
| :--- | :--- |
| `+` | `create` |
| `~` | `update`, `drift-update`, `rotate`, or `pass` |
| `+/-` | `replace` or `drift-replace` with `create-first` order |
| `-/+` | `replace` or `drift-replace` with `delete-first` order |
| `±` | `drift-recreate` |
| `-` | `delete-orphan` or `delete-retired` |
| `!` | `keep-orphan` |

Unchanged `noop` nodes without `rotates` are omitted from the item list and counted as `unchanged` in the final summary line.

### Event stream symbols

Live `deploy` and `destroy` output formats events by type and status:

| Symbol | Event |
| :--- | :--- |
| `→` | `reconciler.deploy.decision` on `stdout` |
| `…` | `reconciler.operation.lifecycle` start on `stdout` |
| `✓` | `reconciler.operation.lifecycle` success on `stdout` |
| `!` | Warning event on `stderr` |

`noop` decisions are omitted from pretty output. Pretty output leaves out lifecycle errors and prints the full error on exit. The JSON stream includes lifecycle errors.

## NDJSON event types

In JSON mode, `deploy` and `destroy` emit newline-delimited `Event` JSON objects (`version: 1`) in camelCase on `stdout`:

```blood [blood/packages/cli/progress.blood]
@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct Event {
    pub version: u64 = 1
    pub level: str = "info"
    pub event: str
    @std.Json(omit_empty)
    pub resource_id: str = ""
    @std.Json(omit_empty)
    pub resource_type: str = ""
    @std.Json(omit_empty)
    pub provider: str = ""
    @std.Json(omit_empty)
    pub operation: str = ""
    @std.Json(omit_empty)
    pub status: str = ""
    @std.Json(omit_empty)
    pub reason: str = ""
    @std.Json(omit_empty)
    pub workflow: str = ""
    @std.Json(omit_empty)
    pub kept_dependencies: Option<Vec<str>> = .None
    @std.Json(omit_empty)
    pub replaced_dependency: str = ""
    @std.Json(omit_empty)
    pub error_message: str = ""
    @std.Json(omit_empty)
    pub message: str = ""
    @std.Json(omit_empty)
    pub field: str = ""
    @std.Json(omit_empty)
    pub issues: Vec<str> = []
    @std.Json(omit_empty)
    pub error_name: str = ""
    @std.Json(omit_empty)
    pub error_call: Option<std.json.Value> = .None
    @std.Json(omit_empty)
    pub credential: str = ""
    @std.Json(omit_empty)
    pub decision: Option<Decision> = .None
    @std.Json(omit_empty)
    pub placeholder: Option<bool> = .None
    @std.Json(omit_empty)
    pub replace_fields: Vec<ReplaceField> = []
    @std.Json(omit_empty)
    pub replace_order: Option<ReplaceOrder> = .None
    @std.Json(omit_empty)
    pub diff: Option<Diff> = .None
}
```

Empty strings, empty lists, and `.None` fields are omitted from JSON output. The reconciler emits these `event` discriminators:

| Event | Description |
| :--- | :--- |
| `reconciler.operation.lifecycle` | Tracks `create`, `read`, `update`, `delete`, and credential steps |
| `reconciler.deploy.decision` | Reports the decision, replace fields, replace order, and placeholder flag |
| `reconciler.drift.detected` | Emits the `diff` object for a drifted resource |
| `reconciler.orphan-deletion.skipped` | Warns that an orphan and any `keptDependencies` have no registered provider |
| `reconciler.create.repeated` | Warns that create retries over an unfinished create that cannot be looked up |
| `reconciler.credential.not-renewed` | Warns that a resource which the deploy didn't finish still has a credential that the deploy replaced |
| `reconciler.source.warning` | Forwards a warning `message` from a credential source read |
| `reconciler.provider.load-failed` | Warns when loading an external provider package fails |
| `reconciler.read.invalid-value` | Warns when a provider read returns an invalid field value |
| `reconciler.source.notice` | Prints an informational message from a credential source |

Lifecycle events emit `level: "error"` when `status` is `"error"`, and `level: "info"` otherwise. Optional `reason` values include `"retired"`, `"dependency-replaced"`, `"taken-over"`, `"read-not-implemented"`, and `"resource-type-not-registered"`.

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
