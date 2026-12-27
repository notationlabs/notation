# State

A deployment is the resources that one app manages in one stage. The state store holds the provider keys, parameters, outputs and dependencies for each resource. Both the Blood and TypeScript engines can open the same records.

| Configuration | Where live deployments keep state |
| --- | --- |
| `notation.App` without a store | SQLite under the app's `.notation` directory |
| `state: .Some(store)` with a Worker name | A managed Cloudflare coordinator |
| `state: .Some(store)` with an existing URL and token | The coordinator at that origin |
| `stateless: true` | No deployment database |

A native CLI command without `--live` uses a separate local preview. It cannot inspect or update these live records.

## Local database

For a local live deployment, the default file is `.notation/workflows.db`. Keep the database for as long as the cloud resources exist. A different machine needs access to the same store to manage them.

Set `NOTATION_DATABASE_PATH` to choose another file. An absolute path is helpful when comparing the two languages from different folders.

```sh [Terminal]
export NOTATION_DATABASE_PATH="$PWD/.notation/workflows.db"
notation plan --stage dev --live
```

Run the export in the directory with the original deployment. A new empty file has no information about existing resources.

## Shared state

The starter uses a managed store. Its declaration is separate from the infrastructure graph so it can be available before deploy takes the lock.

```blood [main.blood]
let store = notation.SharedState {
    name: "notation-starter-state",
    token: .Generate(.Dotenv { path: ".env", key: "NOTATION_STATE_TOKEN" }),
}
let app = notation.App {
    name: "notation-starter",
    default_stage: "dev",
    state: .Some(store),
    typescript_cli: "../node_modules/.bin/notation",
}
```

Install `@notation/cli` and `@notation/cloudflare` alongside the app. The [state deploy command](../cli/state-deploy.md) can create the coordinator before the first plan. A first live deploy can also create it. Later app deploys connect to the pinned URL. An upgrade is an explicit state deployment.

The URL identifies the store and can be committed. The token grants access to the deployments on that store. Keep it private and available to every deployer.

## Connect to an existing store

Use the original HTTPS origin and its token source. The origin has no path, query or fragment.

```blood [main.blood]
let store = notation.SharedState {
    url: "https://state.example.com",
    token: .Env("SHOP_STATE_TOKEN"),
}
```

Pass `state: .Some(store)` in `notation.App`. The TypeScript client opens a WebSocket for the deployment and keeps the lock while Blood runs the providers. An unavailable store stops the command. Changing the location alone cannot transfer any history.

## Stateless deployments

Use a stateless app for resources that can be identified directly by the provider, such as bootstrap infrastructure. Set `stateless: true`, use the stateless declarations and run `notation deploy --live`. A named Worker needs an explicit name and owner.

A stateless deploy has no lock or record of removed declarations. Run one writer at a time. Use distinct physical names if two stages should own different resources. Plan, destroy and dashboard require a stateful app. See [stateless providers](../authoring/resources.md) for custom drivers.
