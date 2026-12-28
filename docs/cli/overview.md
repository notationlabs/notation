# CLI Overview

`@notation/cli` provides the `notation` binary for building, deploying, and inspecting Notation applications. Every command works on one stage of your app. Commands print text for people to read, and JSON events if you pass `--json`.

## Installation

`@notation/cli` requires **Node.js `>=22.13`**.

Install it as a development dependency so local runs and CI share the same version:

```sh [Terminal]
@pm.dev("@notation/cli")
```

The commands in these docs use a `notation` script, which runs the version installed in your project. If your `package.json` doesn't have the script, add it:

```json [package.json]
{
  "scripts": {
    "notation": "notation"
  }
}
```

With pnpm 11 or later, the install stops with `ERR_PNPM_IGNORED_BUILDS` until you decide about esbuild's install script. Notation doesn't need the script, so add this to `pnpm-workspace.yaml` in the root of your project or workspace:

```yaml [pnpm-workspace.yaml]
allowBuilds:
  esbuild: false
```

Don't use `npx notation` or `pnpm dlx notation`. The npm package called `notation` is a different project.

The first `notation deploy` sets up the [state store](../core/state.md#remote-state-managed-cloudflare-store). You can preview the changes before that:

```sh [Terminal]
@pm.run("notation", "plan --stage prod")
```

The CLI prints some commands for you to copy, such as `notation deploy --stage prod`. Run these through the script too.

## Commands

The `notation` binary exposes these commands:

| Command | Purpose |
| :--- | :--- |
| [`notation deploy`](./deploy.md) | Compiles your app, checks drift, and creates, updates and deletes resources to match your code |
| [`notation state deploy`](./state-deploy.md) | Provisions or upgrades a managed state store without deploying the app |
| [`notation plan`](./plan.md) | Previews creates, updates, replacements, and deletions without modifying infrastructure |
| [`notation status`](./status.md) | Lists what is deployed to a stage, from the saved state |
| [`notation destroy`](./destroy.md) | Deletes all tracked resources for a stage in reverse dependency order |
| [`notation watch`](./watch.md) | Watches project files and automatically rebuilds and redeploys changes |
| [`notation compile`](./compile.md) | Bundles infrastructure and runtime modules into `dist/` without resolving a stage |
| [Testing locally](./testing.md) | Runs a handler test and checks the declarations |
| [`notation graph`](./graph.md) | Exposes the evaluated graph and resolves parameters for tools |
| [`notation dashboard`](./dashboard.md) | Starts a local web UI on port `6682` to inspect live stage state |
| [`notation viz`](./viz.md) | Evaluates the infrastructure graph for a stage and prints a Mermaid Live Editor URL |

Remote stores require a [state token](../core/state.md#remote-state-state-token). With `state: false`, only `compile`, `deploy`, `watch`, `graph`, and `viz` work.

## Shared flags

Most commands accept shared flags for project targeting and output formatting (see [CLI Flags](../reference/cli-flags.md) for the full matrix):

| Flag | Purpose |
| :--- | :--- |
| `--config <path>` | Loads a specific `notation.config.ts` and resolves paths from its directory |
| `--stage <stage>` | Overrides `defaultStage` for any command other than `compile` |
| `--json` | Prints JSON on `plan`, `deploy`, `destroy`, `status`, and `state deploy` |

### `--config`

By default, Notation searches upward from the working directory for `notation.config.ts`. Passing `--config <path>` loads a specific config file and resolves project paths from its directory.

Pass `--config` to target an application outside your current working directory:

```sh [Terminal]
@pm.run("notation", "plan --config apps/orders/notation.config.ts --stage prod")
```

`plan` preserves `--config` in the follow-up commands it prints.

### `--stage`

Every command except `compile` targets an `<app>:<stage>` deployment. Pass `--stage <stage>` to override `defaultStage` in `notation.config.ts`.

Target a stage on the command line without editing `notation.config.ts`:

```sh [Terminal]
@pm.run("notation", "deploy --stage prod")
```

If neither `--stage` nor `defaultStage` is set, the command exits with an error.

## Output formatting

Commands print text, in a terminal, in CI, and through a pipe. A script or a coding agent can pass `--json` to `plan`, `deploy`, `destroy` and `status` to get one JSON event on each line. `state deploy --json` prints a single `{ "url" }` object.

In JSON mode, everything that isn't an event goes to `stderr`, so you can pipe the output to tools like `jq`. Run the CLI directly for this, because `npm run` adds its own lines to `stdout`:

```sh [Terminal]
./node_modules/.bin/notation plan --json --stage prod | jq 'select(.event == "plan.resource") | { id, decision }'
```

Each event has `"version": 1` and an `event` name:

```json [stdout (NDJSON)]
{"version":1,"event":"plan.resource","id":"aws:sqs-queue:orders","type":"aws/sqs/Queue","decision":"create"}
```

To read the events yourself, add `--pretty` to indent them.

## Error handling

An error starts with `✗`. If the error comes from your code, the next line names the file, line and column:

```text [stderr]
✗ TypeError: Cannot read properties of undefined (reading 'auditQueueName')
  Source: infra/main.ts:17:43
```

Set `NOTATION_DEBUG=1` to print the whole stack trace. Before Notation prints an error, it replaces the secret values that it knows with `<hidden>`.

`plan`, `deploy` and `destroy` check that they can log in to every cloud provider that the app uses, before they change anything. If a login fails, the error says how to fix it.

## Exit codes

The exit code tells a script or a coding agent whether it's safe to run the command again:

| Code | Meaning |
| :--- | :--- |
| `0` | The command worked |
| `1` | The command failed, and may have changed something |
| `2` | The command stopped before it changed anything |
| `3` | The command needs approval, and changed nothing |

`notation plan` exits with `0` when there are changes to deploy.
