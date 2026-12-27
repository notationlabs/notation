# Notation in Blood

Declare an app in Blood or TypeScript. The Blood CLI can plan and deploy either one. Both engines use the same stage, resource IDs and state. Read [Moving from TypeScript](docs/core/moving-from-typescript.md) before moving an existing deployment.

## Create a Blood app

Install Blood 0.0.23, a C compiler and Node.js 22.13 or newer. The Blood starter requires `create-notation` 0.6.0 or later.

```sh
npm create notation@latest todos -- --blood
cd todos
npm run plan
npm run sim -- GET /todos
```

These commands run locally. The simulator returns one example todo. Edit `app/shared/todos.blood` to change it. The starter builds the native CLI and simulator in `.notation/sdk/bin`. After cloning an app, install its dependencies and run `npm run tools` to build both commands.

## Try the orders example

From the root of the Notation repository, build the CLI and simulator.

```sh
cd blood
blood pkg fetch
mkdir -p .out
blood build notation.cli.main -o .out/notation
blood build notation.sim.main -o .out/sim
export PATH="$PWD/.out:$PATH"
cd examples/orders
notation plan
sim GET /status
```

The [simulator](docs/cli/sim.md) runs the handlers on your machine. A plain `notation deploy` writes to `.notation/fake`. Add `--live` to use your cloud account.

The [Blood quickstart](docs/core/quickstart.md) follows an order through the shop. On the Deploy documentation site, choose **Blood** or **TypeScript** to see the same topic in either language.

The native engine reads SQLite directly. Keep the matching TypeScript tools installed for shared state, credential sources, JavaScript bundles, installed provider classes and the dashboard. The [CLI overview](docs/cli/overview.md#when-you-need-node) explains which process handles each task.

## Start an app from this checkout

Use Node 22.13 or newer and the repository's version of pnpm. From the repository root, run the following commands.

```sh
pnpm install
pnpm --recursive --workspace-concurrency=1 --filter './packages/**' run build
node packages/create-notation/dist/index.js examples/todos --blood --workspace
cd examples/todos
pnpm run plan
pnpm run sim GET /todos
```

`--blood` selects the Blood template. `--workspace` links the packages in this checkout. The starter builds the native tools into `.notation/sdk`. Run `pnpm run tools` again after cloning the app or updating the SDK.

Start with `app/infra/api.blood` for the route and `app/runtime/todos.blood` for the handler. The simulator supplies one example todo. The live handler fetches todos from JSONPlaceholder. Both use the service in `app/shared/todos.blood`.

For a live deploy, install Clang, Zig and zip. Set your AWS credentials and `AWS_REGION`. The starter uses [shared state](docs/core/state.md#shared-state) on Cloudflare, so set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` too. Run `pnpm run deploy --live`. The first deploy saves the state token in the ignored file `app/.env` and writes the store URL to `app/main.blood`. Keep the token private and commit the URL.

Use `pnpm run notation plan --live --engine typescript` to check the deployment with the TypeScript engine. Run `pnpm run destroy --live` to remove the app's resources. The shared store remains available to other stages.

## Learn the model

- [Declare a queue and an API](docs/core/declarations.md)
- [Configure stages, state and credentials](docs/core/project-config.md)
- [Use the CLI](docs/cli/overview.md)
- [Move a deployment between languages](docs/core/moving-from-typescript.md)
- [Follow a declaration through the engine](docs/internals/architecture.md)
