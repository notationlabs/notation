# notation state deploy

Notation Deploy uses `notation state deploy --live` to provision or upgrade the Cloudflare Worker that coordinates [shared state](../core/state.md#managed-cloudflare-store) for a Blood app or a TypeScript config. The store holds deployment history and locks for every stage that shares it.

## Before you start

- Configure `state` with `notation.SharedState` using a non-empty Worker `name` and an explicit token source.
- Install the Blood CLI and curl 8.3.0 or newer. Only TypeScript configurations need the [Node.js packages](./overview.md#nodejs-companion-features) to deploy state.
- Set [Cloudflare credentials](../providers/cloudflare/overview.md) for the store account and verify the account has a `workers.dev` subdomain.
- Keep the token private – anyone with the token can access deployments on that coordinator.

`notation state deploy` requires `--live`. Omitting `--live` exits with usage error code `2`.

## Declare a managed store

Declare the store in `main.blood`:

```blood [main.blood]
let store = notation.SharedState {
    name: "orders-state",
    token: .Generate(.Dotenv { path: ".env", key: "NOTATION_STATE_TOKEN" }),
}
```

Pass `state: .Some(store)` in `notation.App`. Before provisioning, [check that Git ignores `.env`](../core/state.md#managed-cloudflare-store) so the CLI can write the generated token safely.

## Create the store

Run the command once before your first `plan --live`:

```sh [Terminal]
notation state deploy --live --stage dev
```

The Blood CLI looks up the Worker by name and checks its owner. It saves a generated token only after it confirms creation or finds an empty, disabled Worker with the expected owner and service tags. If setup stopped after creating an empty Worker, the retry checks for delayed uploads for at least 20 seconds before treating it as empty. Leave it running. A retry reuses the saved token. An existing deployment needs its original token.

Blood checks that the saved token opens the published version, reads the records and checks the serving version again. Add the printed `url` to your `SharedState` declaration and commit that change. Keep the token in the configured secret source.

## Upgrade the runtime

For a Blood app, the installer puts `notation-coordinator.mjs` beside the `notation` executable. For a manual build, copy `blood/notation-coordinator.mjs` from the same revision into the executable’s directory. Blood checks the file against the SHA-256 digest compiled into the CLI before contacting Cloudflare. For a TypeScript config, the installed `@notation/cloudflare` package supplies the Worker.

Before upgrading from v0.40.0, pause CI and stop watchers. Let deploys and destroys in every stage finish. Update the CLI and the Blood package together on each machine. If you use the TypeScript packages, update them to the same release. Check that the Worker name, URL and token match the existing store. Then run the same command once.

```sh [Terminal]
notation state deploy --live --stage dev
```

Run `notation plan --live` before restarting CI and watchers. Even a plan needs the new coordinator. An app deploy never upgrades the Worker. If you only configured a URL and token, ask the operator to upgrade the coordinator.

The v0.40.0 Blood engine can still plan against the upgraded Worker but cannot deploy or destroy. The old TypeScript engine can still write and lacks the new checks before provider requests. If you upgraded during a deploy, the provider may have accepted a change before the coordinator refused the record. Check the resources and rerun the interrupted command with the updated CLI. Never run `state deploy` from the old checkout to fix this. That would reinstall the old coordinator for every stage.

**Run only one store deployment at a time.** The stage lock cannot protect installation of the coordinator. Two publishers can pass the checks before either writes. The last upload can replace the first, even after one reports success. On a first install they can also save different tokens. Stop other deploys, check which version serves traffic in Cloudflare, restore the token used by that version from the winning installer’s secure copy and rerun `notation state deploy --live`. Keep the Worker and its namespace intact.

## Options

`notation state deploy` accepts these flags:

| Flag | Purpose |
| :--- | :--- |
| `--config <path>` | Selects `package.blood` or a TypeScript config file |
| `--stage <stage>` | Selects the project stage settings |
| `--live` | Provisions or upgrades the real Cloudflare Worker |
| `--json` | Emits a JSON object containing the verified `url` |
| `--pretty` | Forces readable terminal lines |

For automation, run the native binary directly from `app/` with `--json` to capture the verified `{ "url": "..." }` object cleanly.

## If the store is missing

A configured `url` identifies an existing store. Verify the Cloudflare account, Worker name, origin, and token before retrying – pointing at an empty store leaves previous deployment history behind. Unmanaged stores configured only with `url` and `token` cannot be provisioned or upgraded with this command. [`notation destroy`](./destroy.md) removes tracked app resources and leaves the store Worker intact.

## Exit codes

`notation state deploy` exits with one of three status codes:

| Code | Meaning |
| :--- | :--- |
| `0` | Store provisioned or upgraded and endpoint verified |
| `1` | Missing `SharedState`, credential error, or provisioning failure |
| `2` | Usage error such as missing `--live` or unsupported flag |
