# notation watch

`notation watch` monitors your project during local development and automatically recompiles and redeploys changes to a target stage whenever source files are saved.

`watch` connects to the [state store](../core/state.md#remote-state-managed-cloudflare-store) at the URL in `notation.config.ts`. To start watching before your first app deploy, run `notation state deploy` once to create the store and save its URL.

## Usage

Start watch mode for `defaultStage` from your project root:

```sh [Terminal]
@pm.run("notation", "watch")
```

## Options

`notation watch` supports `--config` and `--stage` to target a project config or stage. If neither `--stage` nor `defaultStage` is set, `watch` exits with an error before compiling.

Target a specific stage or config file on the command line:

```sh [Terminal]
@pm.run("notation", "watch --stage staging")
@pm.run("notation", "watch --config orders.config.ts --stage dev")
```

## Watch workflow

`watch` pairs incremental compilation with file watchers to redeploy changes automatically.

### Initial build

When `watch` starts, it compiles your infrastructure `entry` first. If the initial build fails, `watch` logs the error and waits until a valid build succeeds before deploying.

### Watched files

`watch` monitors your infrastructure entrypoint, `files.runtime` modules, and files imported by resource bundles (including linked workspace packages). On Linux, creating a directory and a matching runtime file together triggers a rebuild without a second save. `node_modules/` and dot-directories such as `.notation/` are ignored so state writes never trigger rebuild loops.

### Changes that delete data

`watch` never deletes data. If you save a change that would, such as removing a queue from your code, that deploy stops before it changes anything. `watch` prints what would be deleted, and continues to watch your files. To approve the change, run `notation deploy` in another terminal, which asks first. Or undo the change.

### Coalesced redeploys

Watch waits 500 ms after the last build or bundle change before starting a deploy. Edits saved during an active deploy queue one follow-up deploy instead of interrupting the running deployment.

## Config file changes

`watch` loads configuration once at startup and does not hot-reload config changes. If the config file changes, `watch` prints `<configFile> changed. Restart watch to use the new config.`, finishes any active deploy, and exits with code `1`.

## Output

Each deploy starts with the time and the files that you saved. If nothing changed, it takes a single line:

```text [Terminal]
12:20:31  runtime/worker.ts
~ aws:lambda:worker  0.4s

✓ Deployed orders:dev in 1.2s
  ~ 1 resource updated
  · 8 resources unchanged
12:21:07  infra/main.ts  No changes

Watching orders:dev, Ctrl-C to stop
```

## Watch deploy behaviour

Each deploy differs from [`notation deploy`](./deploy.md) in three ways:

| Aspect | Behaviour |
| :--- | :--- |
| Compilation | Uses the build in `dist/` that `watch` keeps up to date |
| Drift detection | Doesn't look for changes made outside Notation, so deploys are fast. It still reads a resource after an interrupted write or delete. With `state: false`, it reads each resource from the provider |
| Ctrl-C | Passes the signal on to a deploy that is running, and exits once the deploy has stopped |

Run [`notation plan`](./plan.md) when you need to check remote drift.

## Credential handling

`notation watch` never prompts interactively for secrets and does not accept `--credential` or `--replace`. Credentials from [secret sources](../core/secrets.md) and resources with automated `rotate` operations resolve automatically during watch deploys.

When a deploy requires a non-rotatable credential whose value is not in memory, the deploy fails with `UnobtainableCredentialError` while `watch` keeps running for future edits:

```text [stderr]
UnobtainableCredentialError: `orders-api` is new, and takes `webhook.signingSecret`. Notation does not store the value, and `orders/WebhookEndpoint` has no operation that issues another.

  Issue a new value of `signingSecret` at the provider of `orders/WebhookEndpoint`. Then set the environment variable `WEBHOOK_SIGNING_SECRET` to the value, and pass it:
    notation deploy --config /path/to/notation.config.ts --stage dev --credential webhook.signingSecret@5d2e8b17=WEBHOOK_SIGNING_SECRET

  Or replace `webhook`. Deploy deletes `webhook` and creates it again with a new value, so whatever exists only in the old `webhook` is lost:
    notation deploy --config /path/to/notation.config.ts --stage dev --replace webhook@5d2e8b17
Error: Deploy exited with code 1
```

Export the environment variable and run the printed `notation deploy` command once in another terminal:

```sh [Terminal]
export WEBHOOK_SIGNING_SECRET="whsec_..."
@pm.run("notation", "deploy --stage dev --credential webhook.signingSecret@5d2e8b17=WEBHOOK_SIGNING_SECRET")
```

Once that manual deploy updates state, automatic redeploys in `watch` continue normally.
