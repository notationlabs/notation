# notation dashboard

`notation dashboard` launches a local web UI on `http://localhost:6682` to inspect a stage's recorded state in Notation Deploy. You can browse resources by group, follow AWS API Gateway URLs, and watch live state updates during deployments.

## Usage

Start the dashboard from your project root:

```sh [Terminal]
@pm.run("notation", "dashboard")
```

When ready, the server prints the local URL:

```text [Terminal]
Notation dashboard is running on:


➜ http://localhost:6682
```

Open `http://localhost:6682` in your browser and press `Ctrl+C` in the terminal to stop the server.

## Options

| Option | Behavior |
| :--- | :--- |
| `--config <path>` | Load a specific `package.blood` or TypeScript config file |
| `--stage <name>` | Inspect records for the named stage |
| `--live` | Read the configured live state store instead of the local preview |

If neither `--stage` nor `default_stage` is set, `dashboard` exits with an error. `dashboard` starts `@notation/dashboard` through the `typescript_cli` executable configured on your app.

## Local preview records

Without `--live`, a Blood project reads local preview records from `.notation/fake/<app>--<stage>.json`. Run the dashboard alongside [`notation deploy`](./deploy.md) or [`notation watch`](./watch.md) in two terminals:

::code-group

```sh [Terminal 1 (dashboard)]
@pm.run("notation", "dashboard --stage dev")
```

```sh [Terminal 2 (deploy)]
@pm.run("notation", "deploy --stage dev")
```

::

Records from a deploy that finished before you opened the dashboard remain visible in `.notation/fake/`.

## Live state records

Pass `--live` to inspect real deployment state using the same app, stage, and storage settings as the deployment:

```sh [Terminal]
@pm.run("notation", "dashboard --stage dev --live")
```

- For [shared state](../core/state.md#remote-state), the client connects read-only to the coordinator using the original state token.
- For local SQLite state, the dashboard reads `.notation/workflows.db` or the path set in `NOTATION_DATABASE_PATH`.
- Stateless apps exit with an error because they keep no state store.

Because the dashboard opens state read-only, it never acquires a deployment hold or blocks concurrent deploys.

## Resource tree and details

The left sidebar organizes every recorded resource by its group ancestry, and the right pane displays the selected resource:

| Element | Behavior |
| :--- | :--- |
| Nested groups | Renders resource groups as `<group.type> <group.id>` headings |
| Group sorting | Orders groups alphabetically at each level by type and ID |
| Ungrouped section | Lists standalone resources under an `Ungrouped` heading |
| Retired badges | Shows a retired count on resources with superseded instances |
| Detail pane | Displays resource ID, type, and retired instance entries |

On initial load, the UI selects the first API Gateway resource or falls back to the first resource in state. AWS API Gateway resources show an **Open in AWS console→** link and a clickable endpoint URL. Cloudflare `WorkerScript` resources also show the Worker script name.

When a replacement leaves superseded instances awaiting cleanup, the detail pane lists each retired instance's timestamp and output JSON until the next deploy deletes it.
