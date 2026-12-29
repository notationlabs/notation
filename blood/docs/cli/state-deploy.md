# notation state deploy

Notation Deploy uses `notation state deploy --live` to provision or upgrade the Cloudflare Worker that coordinates [shared state](../core/state.md#remote-state-managed-cloudflare-store) for a Blood app or a TypeScript config. The store holds deployment history and locks for every stage that shares it.

## Before you start

- Configure `state` with `notation.SharedState` using a non-empty Worker `name` and an explicit token source.
- Install the Blood CLI and `curl`. Only TypeScript configurations need the [Node.js packages](./overview.md#nodejs-companion-features) to deploy state.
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

Pass `state: .Some(store)` in `notation.App`. Ensure `.env` is ignored by Git before running the command so the CLI can write the generated token safely.

## Create the store

Run the command once before your first `plan --live`:

```sh [Terminal]
notation state deploy --live --stage dev
```

The Blood CLI looks up the Worker by name and checks its owner. It saves a generated token only after it confirms creation or finds an empty, disabled Worker with the expected owner and service tags. A retry reuses the saved token. An existing deployment needs its original token.

Blood checks that the saved token opens the published version, reads the records and checks the serving version again. Add the printed `url` to your `SharedState` declaration and commit that change. Keep the token in the configured secret source.

## Upgrade the runtime

The installer puts `notation-coordinator.mjs` beside the `notation` executable. For a manual build, copy `blood/notation-coordinator.mjs` from the same revision into the executable’s directory. Blood checks the file against the SHA-256 digest compiled into the CLI before contacting Cloudflare.

Update the CLI, let deploys in all stages finish, and confirm that the Worker name, URL and token match the existing store. Then run the same command.

```sh [Terminal]
notation state deploy --live --stage dev
```

Regular app deploys connect directly to the pinned URL and never upgrade the store Worker. If the CLI reports that the store is too old, let the active deploys of every stage finish, and then upgrade the existing Worker. The CLI needs a coordinator that checks the lock of a deployment on each write.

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
