# CLI overview

Notation Deploy ships a native `notation` binary that builds, previews, deploys, and inspects Blood applications – and can also run TypeScript projects configured with `notation.config.ts`. Every command isolates state per stage and prints text unless you pass `--json`.

## Install

Install Blood 0.0.23, a C compiler and Git. The install script builds `notation` and [`sim`](./sim.md) from source and installs them with `notation-coordinator.mjs` in `~/.notation/bin`.

```sh [Terminal]
curl -fsSL https://raw.githubusercontent.com/notationlabs/notation/HEAD/blood/install.sh -o install.sh
sh install.sh
export PATH="$HOME/.notation/bin:$PATH"
```

By default the installer selects the latest stable Git tag. To choose a release, pass its tag to `sh install.sh`. For an existing project, change the `notation` dependency’s `.Git` tag in `package.blood` to the same tag, run `blood pkg lock` in the project and commit both `package.blood` and `package.lock`. If you use the [TypeScript CLI](#nodejs-companion-features), update it and the framework packages to match. For shared state, follow the [coordinator upgrade](./state-deploy.md#upgrade-the-runtime) before running a live plan.

`notation new` pins the dependency for a new project.

```sh [Terminal]
notation new orders
cd orders
```

Run `notation --help` for the list of commands, or `notation deploy --help` for one command. Use `notation --version` to check the installed version.

A live plan looks for a [managed state store](../core/state.md#remote-state-managed-cloudflare-store) by name if the app has no store URL yet. The first live deploy can create it.

For shared state, AWS, Cloudflare and Infisical, install [curl 8.3.0 or newer](https://curl.se/docs/optionsall.html) with HTTPS support. Blood uses curl’s `--variable` and `--expand-*` options to keep credentials out of command arguments. You can compile a Blood app and package single files offline.

## Commands

The native `notation` binary exposes these commands:

| Command | Purpose |
| :--- | :--- |
| `notation new <dir>` | Creates an app with an API and a Lambda function |
| [`notation deploy`](./deploy.md) | Compiles your app, checks drift, and reconciles resources to match your code |
| [`notation state deploy`](./state-deploy.md) | Provisions or upgrades a managed shared state Worker without deploying the app |
| [`notation plan`](./plan.md) | Previews creates, updates, replacements, and deletions without modifying resources |
| [`notation status`](./status.md) | Lists saved resources, unfinished work and public URLs |
| [`notation destroy`](./destroy.md) | Deletes all tracked resources for a stage in reverse deployment order |
| [`notation watch`](./watch.md) | Watches source files and redeploys after each edit |
| [`notation compile`](./compile.md) | Builds deployment artifacts without deploying the app |
| [`sim`](./sim.md) | Runs Blood handlers and event routes locally |
| [`notation graph`](./graph.md) | Prints the evaluated graph and answers parameter requests over stdin |
| [`notation dashboard`](./dashboard.md) | Opens the stage in the local Notation dashboard |
| [`notation viz`](./viz.md) | Prints a Mermaid Live Editor URL for the dependency graph |

With `stateless: true`, only `compile`, `graph`, `viz`, `deploy --live`, and `watch --live` are supported. `plan`, `status`, `destroy`, `dashboard`, and `state deploy` require a stateful app.

## Live cloud safety gate

Real cloud operations always require `--live`. Without `--live`, `plan`, `deploy`, `destroy` and `watch` in a stateful Blood app run a local dry preview backed by `.notation/fake/<app>--<stage>.json`, make no cloud calls, and print `This made no cloud calls, and doesn't show changes to handler code. Add --live to use the real cloud.` at the end of `deploy`, `destroy`, and `watch`.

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
| `--json` | Prints JSON on `plan`, `deploy`, `destroy`, `status` and `state deploy` |
| `--pretty` | Indents each event when combined with `--json` |

Value flags accept either a space or `=` between the flag and its value, as in `--stage=prod`.

### `--config`

Without `--config`, the CLI searches upward from your working directory for `notation.config.ts` or `package.blood`, stopping at `package.json` if neither is found first. When both project files exist in the same directory, the CLI selects `notation.config.ts`. Pass `--config ./package.blood` to target the Blood project explicitly.

Pass `--config` to target an app outside your current directory:

```sh [Terminal]
notation plan --config apps/orders/package.blood --stage prod --live
```

If `NOTATION_DATABASE_PATH` is a relative path other than `:memory:`, the CLI resolves it against your original working directory before switching into the project directory. `plan` preserves `--config` in follow-up `deploy` commands it prints.

### `--stage`

Every deployment targets `<app>:<stage>`. Pass `--stage <name>` to override `default_stage`:

```sh [Terminal]
notation deploy --stage prod --live
```

Both app and stage names must be name-safe: 1 to 32 lowercase ASCII letters, digits, or single hyphens, with no leading, trailing, or double hyphens. If neither `--stage` nor `default_stage` is set, the command exits with code `1`.

### `--engine`

The default engine is `blood`. To run a live `plan`, `deploy`, `destroy`, or `watch` using the TypeScript reconciler instead, pass `--engine typescript` together with `--live`:

```sh [Terminal]
notation plan --stage prod --live --engine typescript
```

For a Blood project, the TypeScript CLI reads the resource graph from standard input. It cannot ask a question on that pipe. If the command exits with code `3`, check the list and run the printed command with its `--approve` code.

The project language controls how declarations are evaluated. `--engine` selects which reconciler applies them. See [Moving from TypeScript](../core/moving-from-typescript.md) for parity details.

## Node.js companion features

With Blood declarations and the default engine, you can use SQLite, shared state, built-in credentials, AWS and Cloudflare without Node.js. This includes installing the coordinator and deploying stateless Workers. Blood packages single files and Lambda executables for either engine without a system `zip` command.

For the features below, install Node.js 22.13 or newer and add `@notation/cli` to your app. Include the provider packages your TypeScript code or engine uses. For example, for both AWS and Cloudflare run

```sh [Terminal]
@pm.add("@notation/cli @notation/aws @notation/cloudflare")
```

Match the CLI and provider versions to the native command. When the native command finds a different `@notation/cli` version, it prints an update command. Include `@notation/1password` or `@notation/infisical` when using those sources with the TypeScript engine.

pnpm links packages into `node_modules`, and Blood refuses links beside its source files. With pnpm, [put the Blood files in a folder of their own](../core/project-config.md#keep-both-languages-in-the-same-project).

| Feature | Role of Node.js |
| :--- | :--- |
| TypeScript declarations | Evaluates `notation.config.ts` and answers graph requests |
| TypeScript engine | Runs the TypeScript reconciler for live commands |
| Custom credential sources | Runs the TypeScript source class |
| External bundles | Builds JavaScript bundles and inspects external Worker exports for Durable Object and Workflow bindings |
| Installed providers | Loads third-party resource classes and runs stateless apps that use those classes |
| Dashboard | Serves the local inspection UI |

The CLI looks for `node_modules/.bin/notation` in the folder of `package.blood` or `notation.config.ts`, and then in the folders above it. If the packages are somewhere else, set `typescript_cli` in `notation.App`.

## Output formatting

Output is text unless you pass `--json`. A live command names the deployment and the accounts it checked. `deploy` asks before deleting data and `destroy` asks before deleting resources. In a script, review the list and rerun the command with `--approve <code>`. Pass `--yes` only when the script may delete any data.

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

`notation plan` exits with `0` when there are changes to deploy. `notation watch` exits with `1` if `package.blood` or the deployment settings change, after a deploy that is running has finished.
