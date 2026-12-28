# CLI Flags

`@notation/cli` provides the `notation` binary for building, planning, deploying, destroying, and inspecting Notation applications on Node.js `>=22.13`.

## Commands

Every command except `compile` resolves an `<app>:<stage>` deployment from `notation.config.ts`:

| Command | Description |
| :--- | :--- |
| `notation compile` | Bundles infrastructure and runtime modules into `dist/` |
| `notation dashboard` | Starts the local state viewer on port `6682` |
| `notation deploy` | Compiles, acquires the deployment hold, and creates, updates and deletes resources |
| `notation destroy` | Compiles and deletes persisted resources in reverse dependency order |
| `notation plan` | Compiles and previews pending changes with drift detection |
| `notation status` | Lists what is deployed to a stage, from the saved state |
| `notation state deploy` | Provisions or upgrades the [managed store](../core/state.md#remote-state-managed-cloudflare-store) without deploying the app |
| `notation viz` | Evaluates the resource graph and prints a Mermaid Live Editor URL |
| `notation watch` | Watches project files and redeploys via child `deploy` runs |

## Shared flags

Shared flags behave identically across every command that accepts them:

| Flag | Description |
| :--- | :--- |
| `--config <path>` | Loads an explicit `notation.config.ts` path |
| `--stage <name>` | Sets the target deployment stage |
| `--json` | Prints JSON on `stdout` |
| `--pretty` | Indents the JSON events of `--json` |

`--config` works on all commands. Without it, Notation searches upward from `process.cwd()` for `notation.config.ts`, stopping at the first directory containing `package.json`, and resolves `entry`, `dist/`, and the local SQLite path relative to the config directory.

`--stage` works on every command except `compile`. It defaults to `defaultStage` in `notation.config.ts`, failing if neither is set, and requires `1` to `32` characters from `a-z`, `0-9`, and `-` with no leading, trailing, or double `-`.

`--json` works on `plan`, `deploy`, `destroy`, `status`, and `state deploy`, and sends everything that isn't JSON to `stderr`. `--pretty` has no effect without `--json`.

## Per-command flags

Command-specific flags control compilation, drift checks, replacements, and credential injection:

| Flag | Description |
| :--- | :--- |
| `--no-compile` | Skips compilation and deploys existing `dist/` output |
| `--no-drift-detection` | Skips live `read` drift checks on unchanged resources |
| `--replace <target>` | Forces replacement of a recorded resource matching state |
| `--override-loss-protection <id>` | Bypasses class-level `rejectChange` guards for a replaced resource |
| `--credential <target>` | Supplies a non-rotatable credential from an environment variable |
| `--concurrency <count>` | Sets how many resources deploy or destroy changes at once |

`--no-compile` and `--no-drift-detection` work only on `deploy`; `--no-drift-detection` still runs new resources, parameter updates, and credential sources.

`--concurrency` works on `deploy` and `destroy`, takes a whole number of at least `1`, and defaults to `10`. `--concurrency 1` changes one resource at a time.

`--replace` is repeatable on `deploy` (`<id>@<hash>`) and `plan` (`<id>[@<hash>]`). It fails if `<id>` is missing from code or state, has an unfinished `"creating"` record, or is a credential source.

`--override-loss-protection` is repeatable on `deploy` and `plan`. Each `<id>` requires a matching `--replace` naming the same `<id>`, and the flag does not bypass parameter-level `rejectReplace` guards.

`--credential` is repeatable on `deploy` (`<id>.<credential>@<hash>=<variable>`) and `plan` (`<id>.<credential>[@<hash>]=<variable>`), reading `process.env[variable]`. It rejects duplicate `<id>.<credential>` targets, missing resources, credential sources, credentials with `rotate`, uncreated or `"creating"` records, and resources named by `--replace`.

## State mode behaviour

Project `state` configuration changes command and flag availability:

| Mode | Command and flag rules |
| :--- | :--- |
| Managed remote | Only `state deploy` can upgrade the store. Without a URL, `deploy` finds or creates the store. `plan` looks for the store, and plans against an empty state if the store doesn't exist. `watch`, `destroy`, `status`, and `dashboard` need the URL in the config |
| Unmanaged remote | `{ url, token }` supports all app commands using a [state token](../core/state.md#remote-state-state-token) |
| Local tests | `state: sqlite()` supports all app commands |
| Stateless | `plan`, `destroy`, `status`, and `dashboard` stop with an error; `deploy` rejects `--replace`, `--override-loss-protection`, `--credential`, `--no-drift-detection`, and `--concurrency`; `viz` uses `"stateless"` mode; `watch` omits `--no-drift-detection` in child `deploy` runs |

## Target string syntax

Override flags parse resource identifiers, instance hashes, and environment variable names using deterministic delimiters.

### Instance hashes

An instance hash is the first 8 lowercase hexadecimal characters of `SHA-256(JSON.stringify([deploymentId, sortedPrimaryKeys]))` (`[0-9a-f]{8}`). Uppercase hex inputs are normalised to lowercase. `notation plan` validates `@<hash>` when supplied and prints ready-to-run `notation deploy` commands containing resolved hashes; `notation deploy` requires `@<hash>` on new runs.

### Replace targets

`--replace` parses `<id>@<hash>` at the last `@`:

```text [Target format]
--replace <id>          (valid on plan)
--replace <id>@<hash>   (required on deploy)
```

If there is no `@` after index `0` or the suffix is not 8 hex characters, the entire value is parsed as `<id>` without a hash. Hex suffixes of any other length for a known resource ID fail validation.

### Loss-protection targets

`--override-loss-protection` accepts the bare resource `<id>` with no `@<hash>` suffix:

```text [Target format]
--override-loss-protection <id>
```

Each named `<id>` must also appear in a `--replace` flag on the same invocation.

### Credential targets

`--credential` parses `<id>.<credential>[@<hash>]=<variable>` from right to left:

```text [Target format]
--credential <id>.<credential>=<ENV_VAR>          (valid on plan)
--credential <id>.<credential>@<hash>=<ENV_VAR>   (required on deploy)
```

Splitting at the last `=` yields `<variable>`, splitting at the last `@` after the last `.` extracts `<hash>`, and splitting at the last `.` separates `<id>` (which may contain dots) from `<credential>`. In `deploy`, `process.env[variable]` must be set and non-empty.

## Output

Output is text unless you pass `--json`:

| Output | `stdout` | `stderr` |
| :--- | :--- | :--- |
| Text | Progress and results | Errors and warnings |
| `--json` on `plan`, `deploy`, `destroy`, and `status` | One JSON event on each line | Everything else |
| `--json` on `state deploy` | One `{ "url": "https://…" }` object | Everything else |

Text has colours in a terminal. Set `NO_COLOR` to turn them off. In a terminal, the rows of the resources that Notation is working on also update in place.

Notation asks questions only when `stdin` and `stdout` are both terminals. It never asks in CI, or when it finds an environment variable that a coding agent sets, such as `CLAUDECODE` or `CODEX_SANDBOX`.

## Exit codes

| Code | Meaning |
| :--- | :--- |
| `0` | The command worked |
| `1` | The command failed, and may have changed something |
| `2` | The command stopped before it changed anything, for example because of an invalid flag, an error in your code, or a failed login |
| `3` | The command needs approval, and changed nothing |

`notation plan` exits with `0` when there are changes to deploy. `notation watch` exits with `1` if `notation.config.ts` changes, after a deploy that is running has finished.

## Pretty symbols

Pretty output formats plan summary lines and live reconciler events with distinct single-character prefixes.

### Plan summary symbols

`notation plan` prints each changed node using these prefixes:

| Symbol | Meaning |
| :--- | :--- |
| `+` | `create` |
| `~` | `update`, `drift-update`, `rotate`, or `pass` |
| `+/-` | `replace` or `drift-replace` with `replaceOrder: "create-first"` |
| `-/+` | `replace` or `drift-replace` with `replaceOrder: "delete-first"` |
| `±` | `drift-recreate` |
| `-` | `delete-orphan` or `delete-retired` |
| `!` | `keep-orphan` |

`noop` nodes that rotate or pass credentials use `~`; unchanged `noop` nodes without `rotates` are omitted from the item list and counted as `unchanged` in the final summary line.

### Event stream symbols

Live reconciler subscribers format each `ReconcilerEvent` line by event type and status:

| Symbol | Event |
| :--- | :--- |
| `→` | `reconciler.deploy.decision` on `stdout` |
| `~` | `reconciler.drift.detected` with indented JSON diff on `stdout` |
| `…` | `reconciler.operation.lifecycle` start on `stdout` |
| `✓` | `reconciler.operation.lifecycle` success on `stdout` |
| `-` | `reconciler.operation.lifecycle` skip on `stdout` |
| `○` | `reconciler.operation.lifecycle` dry-run on `stdout` |
| `✗` | `reconciler.operation.lifecycle` error on `stderr` |
| `!` | Warning event on `stderr` |

`noop` decisions are omitted from `reconciler.deploy.decision`. Error lines (`✗`) are followed by error details on `stderr`. Warning events (`!`) cover `hold.waiting`, `orphan-deletion.skipped`, `provider.load-failed`, and `source.warning`.

## NDJSON event types

In JSON mode, `deploy` and `destroy` emit newline-delimited `WireReconcilerEvent` JSON objects (`EVENT_STREAM_VERSION = 1`) on `stdout`:

```ts [Protocol types]
export const EVENT_STREAM_VERSION = 1 as const;

export type WireReconcilerEvent = ReconcilerEvent & {
  version: typeof EVENT_STREAM_VERSION;
};
```

Each line carries `version: 1`, `level` (`"info" | "warn" | "error"`), and one of these `event` discriminators:

| Event | Description |
| :--- | :--- |
| `reconciler.operation.lifecycle` | Tracks `create`, `read`, `update`, `delete`, `rotate`, and `load` steps |
| `reconciler.deploy.decision` | Reports the planned decision and replace order for a resource |
| `reconciler.drift.detected` | Emits the live `diff` record for a drifted resource |
| `reconciler.hold.waiting` | Warns that `executionId` is waiting on `holderExecutionId` |
| `reconciler.orphan-deletion.skipped` | Warns when an unregistered orphan and `keptDependencies` are skipped |
| `reconciler.provider.load-failed` | Warns when loading a `provider` package fails |
| `reconciler.source.warning` | Forwards a warning `message` from a credential source |
| `reconciler.create.repeated` | Warns that deploy creates a resource again over an unfinished create that it can't look up, which may have left a resource with no record |

Lifecycle events include `operation`, `status` (`"start" | "success" | "error" | "skip" | "dry-run"`), `resourceId`, `resourceType`, and optional `reason` (`"taken-over" | "dependency-replaced" | "retired" | "read-not-implemented" | "not-created" | "key-unknown" | "passed"`), `replacedDependency`, `credential`, `errorName`, and `errorMessage`. Decision events include `resourceId`, `resourceType`, `decision` (`"create" | "update" | "replace" | "drift-update" | "drift-replace" | "drift-recreate" | "noop"`), optional `replaceFields`, `replaceOrder` (`"create-first" | "delete-first"`), and `placeholder: true`.
