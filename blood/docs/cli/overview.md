# CLI overview

Notation Deploy ships a native `notation` binary that builds, previews, deploys, and inspects Blood applications – and can also run TypeScript projects configured with `notation.config.ts`. Every command isolates state per stage and chooses human-readable or JSON output automatically.

## Project setup

Create a project with `create-notation --blood` so your workspace includes `@notation/blood`, the native tools under `.notation/sdk`, and npm scripts wired to run inside `app/`:

```sh [Terminal]
@pm.dlx("create-notation@latest orders --blood")
cd orders
```

The generated `package.json` includes a `notation` script that runs `cd app && ../.notation/sdk/bin/notation`, plus shorthands such as `plan`, `deploy`, `destroy`, `compile`, `watch`, `dashboard`, `viz`, and `sim`. Run CLI commands through the script:

```sh [Terminal]
@pm.run("notation", "state deploy --live")
@pm.run("notation", "plan --stage prod --live")
```

For apps using a [managed shared state store](../core/state.md#remote-state-managed-cloudflare-store), run `notation state deploy --live` before your first `plan` so the store URL is recorded in `app/main.blood`. Do not run `npx notation` or `@pm.dlx("notation")` – the npm package named `notation` is a different project.

## Commands

The native `notation` binary exposes these commands:

| Command | Purpose |
| :--- | :--- |
| [`notation deploy`](./deploy.md) | Compiles your app, checks drift, and reconciles resources to match your code |
| [`notation state deploy`](./state-deploy.md) | Provisions or upgrades a managed shared state Worker without deploying the app |
| [`notation plan`](./plan.md) | Previews creates, updates, replacements, and deletions without modifying resources |
| [`notation destroy`](./destroy.md) | Deletes all tracked resources for a stage in reverse deployment order |
| [`notation watch`](./watch.md) | Watches source files and redeploys after each edit |
| [`notation compile`](./compile.md) | Builds deployment artifacts without deploying the app |
| [`sim`](./sim.md) | Runs Blood handlers and event routes locally |
| [`notation graph`](./graph.md) | Prints the evaluated graph and answers parameter requests over stdin |
| [`notation dashboard`](./dashboard.md) | Opens the stage in the local Notation dashboard |
| [`notation viz`](./viz.md) | Prints a Mermaid Live Editor URL for the dependency graph |

With `stateless: true`, only `compile`, `graph`, `viz`, `deploy --live`, and `watch --live` are supported. `plan`, `destroy`, `dashboard`, and `state deploy` require a stateful app.

## Live cloud safety gate

Real cloud operations always require `--live`. Without `--live`, Blood commands run a local dry preview backed by `.notation/fake/<app>--<stage>.json`, make no cloud calls, and print `This made no cloud calls, and doesn't show changes to handler code. Add --live to use the real cloud.` at the end of `deploy`, `destroy`, and `watch`.

Several commands and features require `--live` and exit with an error if it is omitted:

| Feature | Behavior |
| :--- | :--- |
| State deploy command | Exits with usage error code `2` |
| TypeScript apps | Fails except for `compile`, `graph`, and `viz` |
| Stateless apps | Fails for `deploy` and `watch` |
| Credential sources | Fails for `plan`, `deploy`, and `watch` |
| Installed provider classes | Fails for `plan`, `deploy`, `watch`, and `destroy` |
| TypeScript engine | Exits with usage error code `2` |
| Manual credentials | Exits with usage error code `2` |
| Skipping compile on deploy | Exits with usage error code `2` |

Local preview is useful for checking graph structure and diffs before touching an account, but it cannot verify IAM permissions, read remote drift, or return real provider outputs.

## Shared flags

Most commands accept shared flags for targeting a project, selecting a reconciler, and controlling output formatting. See [CLI flags](../reference/cli-flags.md) for the full matrix.

| Flag | Purpose |
| :--- | :--- |
| `--config <path>` | Selects `package.blood` or a TypeScript config file |
| `--stage <stage>` | Overrides `default_stage` in `notation.App` |
| `--live` | Targets real cloud providers and configured live state |
| `--engine blood` | Uses the native Blood reconciler |
| `--engine typescript` | Delegates live reconciliation to `@notation/cli` |
| `--json` | Forces JSON output on `plan`, `deploy`, `destroy`, and `state deploy` |
| `--pretty` | Forces human-readable output on `plan`, `deploy`, `destroy`, and `state deploy` |

Value flags accept either a space or `=` as separator, for example `--stage=prod`. Passing both `--json` and `--pretty` exits with usage error code `2`.

### `--config`

Without `--config`, the CLI searches upward from your working directory for `notation.config.ts` or `package.blood`, stopping at `package.json` if neither is found first. When both project files exist in the same directory, the CLI selects `notation.config.ts`. Pass `--config package.blood` to target the Blood project explicitly.

Pass `--config` to target an app outside your current directory:

```sh [Terminal]
@pm.run("notation", "plan --config apps/orders/package.blood --stage prod --live")
```

If `NOTATION_DATABASE_PATH` is a relative path other than `:memory:`, the CLI resolves it against your original working directory before switching into the project directory. `plan` preserves `--config` in follow-up `deploy` commands it prints.

### `--stage`

Every deployment targets `<app>:<stage>`. Pass `--stage <name>` to override `default_stage`:

```sh [Terminal]
@pm.run("notation", "deploy --stage prod --live")
```

Both app and stage names must be name-safe: 1 to 32 lowercase ASCII letters, digits, or single hyphens, with no leading, trailing, or double hyphens. If neither `--stage` nor `default_stage` is set, the command exits with code `1`.

### `--engine`

The default engine is `blood`. To run a live `plan`, `deploy`, `destroy`, or `watch` using the TypeScript reconciler instead, pass `--engine typescript` together with `--live`:

```sh [Terminal]
@pm.run("notation", "plan --stage prod --live --engine typescript")
```

The project language controls how declarations are evaluated; `--engine` selects which reconciler applies them. See [Moving from TypeScript](../core/moving-from-typescript.md) for parity details.

## Node.js companion features

Core Blood commands, local SQLite state, and direct AWS and Cloudflare provider calls run natively without Node.js. A starter project sets `typescript_cli` in `app/main.blood` so the native CLI can delegate specific features to `@notation/cli` on Node.js 22.13 or newer:

| Feature | Role of Node.js |
| :--- | :--- |
| TypeScript declarations | Evaluates `notation.config.ts` and answers graph requests |
| TypeScript engine | Runs the TypeScript reconciler for live commands |
| Shared state | Connects to the Cloudflare Worker coordinator and holds the lease |
| Credential sources | Reads source revisions and passes values to provider writes |
| External bundles | Builds JavaScript bundles and packages runtime files |
| Installed providers | Loads third-party resource classes and stateless drivers |
| Dashboard | Serves the local inspection UI |

For Blood apps, set `typescript_cli` relative to the package directory, such as `"../node_modules/.bin/notation"`.

## Output formatting

For `plan`, `deploy`, `destroy`, and `state deploy`, the CLI selects readable output when `stdout` is a terminal or when `CI` is non-empty and not `false` or `0`. When piped outside CI, the CLI switches to JSON automatically and writes a notice to `stderr`:

```text [stderr]
stdout is not a terminal, so the output is JSON. Pass --pretty for readable output.
```

Pass `--json` for structured output (`Plan` JSON for `plan`, `{ "url": ... }` for `state deploy`, NDJSON events for `deploy` and `destroy`) or `--pretty` to keep readable lines when piping.

In JSON mode, banners and warnings go to `stderr` so `stdout` stays valid JSON. Invoke the binary directly from `app/` so package manager output does not mix into `stdout`:

```sh [Terminal]
./.notation/sdk/bin/notation plan --stage prod --live --json | jq '.nodes[] | { id, decision }'
```

During `deploy --json` and `destroy --json`, each event line on `stdout` carries `"version": 1`:

```json [stdout (NDJSON)]
{"version":1,"level":"info","event":"reconciler.deploy.decision","resourceId":"sqs-queue:orders","resourceType":"aws/sqs/Queue","decision":"create"}
```

## Exit codes

Commands exit with one of three status codes:

| Code | Meaning |
| :--- | :--- |
| `0` | Success, including `plan` with pending changes and `--help` |
| `1` | Operation failure such as compilation, validation, credential, lock, or provider error |
| `2` | Usage error such as unknown command, invalid flag value, or incompatible flag combination |
