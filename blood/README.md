# Notation in Blood

Declare an app in Blood or TypeScript. The Blood CLI can plan and deploy either one. Both engines use the same stage, resource IDs and state. Read [Moving from TypeScript](docs/core/moving-from-typescript.md) before moving an existing deployment.

Upgrading an existing app? Read the [Blood release notes](CHANGELOG.md) before the first live plan, especially if you share state or use Cloudflare queues.

## Create an app

Install Blood 0.0.23, a C compiler and Git. Then build the commands `notation` and `sim`, and create an app:

```sh
curl -fsSL https://raw.githubusercontent.com/notationlabs/notation/HEAD/blood/install.sh -o install.sh
sh install.sh
export PATH="$HOME/.notation/bin:$PATH"
notation new todos
cd todos
sim GET /todos
notation plan
```

`sim` and `notation plan` run on your machine without a cloud account. The app has one dependency, the package `notation`, which Blood fetches from this repository. The [AWS quickstart](docs/core/quickstart.md) explains the files. To build the Lambda for a live plan or deploy, install Clang and Zig. For a Worker, follow the [Cloudflare quickstart](docs/providers/cloudflare/overview.md#quickstart) in a fresh project with `wasm-ld` on your path.

Blood apps don't need Node.js. Some [optional features](docs/cli/overview.md#nodejs-companion-features), such as JavaScript bundling and the dashboard, use the TypeScript packages.

## Work on this checkout

From the root of the repository, build the commands and try the orders example:

```sh
blood pkg fetch
mkdir -p blood/.out
blood build notation.cli.main -o blood/.out/notation
cp blood/notation-coordinator.mjs blood/.out/
blood build notation.sim.main -o blood/.out/sim
export PATH="$PWD/blood/.out:$PATH"
cd blood/examples/orders
notation plan
sim GET /status
```

To test the installer with a branch that you haven't pushed, run `NOTATION_REPO="file://$PWD" sh blood/install.sh <branch>`. Apps that you create with it fetch the package from your checkout, so set `BLOOD_PKG_ALLOW_LOCAL=1`.

## Learn the model

- [Declare a queue and an API](docs/core/declarations.md)
- [Configure stages, state and credentials](docs/core/project-config.md)
- [Use the CLI](docs/cli/overview.md)
- [Move a deployment between languages](docs/core/moving-from-typescript.md)
- [Follow a declaration through the engine](docs/internals/architecture.md)
