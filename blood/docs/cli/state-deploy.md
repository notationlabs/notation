# notation state deploy

Notation Deploy uses `notation state deploy --live` to provision or upgrade the Cloudflare Worker that coordinates [shared state](../core/state.md#remote-state-managed-cloudflare-store) for a Blood app or a TypeScript config. The store holds deployment history and locks for every stage that shares it.

## Before you start

- Configure `state` with `notation.SharedState` using a non-empty Worker `name` and an explicit token source.
- Install `@notation/cli` and `@notation/cloudflare` alongside the app on Node.js 22.13 or newer, and set `typescript_cli` in `app/main.blood`.
- Set [Cloudflare credentials](../providers/cloudflare/overview.md) for the store account and verify the account has a `workers.dev` subdomain.
- Keep the token private – anyone with the token can access deployments on that coordinator.

`notation state deploy` requires `--live`. Omitting `--live` exits with usage error code `2`.

## Declare a managed store

Projects created with `create-notation --blood` declare a managed store in `app/main.blood`:

```blood [app/main.blood]
let store = notation.SharedState {
    name: "notation-starter-state",
    token: .Generate(.Dotenv { path: ".env", key: "NOTATION_STATE_TOKEN" }),
}
```

Pass `state: .Some(store)` in `notation.App`. Ensure `app/.env` is ignored by Git before running the command so the CLI can write the generated token safely.

## Create the store

Run the command once before your first `plan --live`:

```sh [Terminal]
@pm.run("notation", "state deploy --live --stage dev")
```

The CLI delegates provisioning to `typescript_cli` and looks up the Worker by name. On first creation, a writable token source saves a generated value. If the Worker already exists, supply its original token – a new value cannot rotate the secret on an existing Worker.

After verifying the endpoint, the CLI writes the `url` into `app/main.blood` when it recognizes a single `notation.SharedState` literal with `name` first (or `blood/main.blood` when `src: "blood"` is set in `package.blood`). For a computed store, add the printed URL to your `SharedState` declaration yourself. Commit the URL and keep the token in your configured secret source so other machines and CI can reach the same store.

## Upgrade the runtime

Install the planned version of `@notation/cloudflare`, confirm the Worker name, URL, and token match the existing store, and rerun the same command:

```sh [Terminal]
@pm.run("notation", "state deploy --live --stage dev")
```

Regular app deploys connect directly to the pinned URL and never upgrade the store Worker. If the CLI reports that the store is too old, upgrade the existing Worker so clients using Durable 0.12 can read `heap.readHistory` from the same history.

**Run only one store deployment at a time.** Bootstrapping the coordinator takes no app lock. `--stage` selects the project settings, and multiple stages can share one Worker.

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
