# CLI overview

The native `notation` command can read a Blood package or a TypeScript project. Run it from the app directory. For a starter created with `--blood`, `pnpm run notation` runs the native command from `app/`.

## Choose the program

The [quickstart](../core/quickstart.md) puts the binary on your path. If you also installed `@notation/cli`, `pnpm exec notation` runs the TypeScript executable in that package. The two executables have different defaults.

**The native CLI uses a local preview for Blood apps unless you pass `--live`.** The TypeScript executable deploys to the cloud. A TypeScript app run through the native CLI needs `--live` for deployment operations.

| Task | Command |
| --- | --- |
| Preview changes | [`notation plan`](./plan.md) |
| Apply the graph | [`notation deploy`](./deploy.md) |
| Provision or upgrade the store | [`notation state deploy --live`](./state-deploy.md) |
| Remove tracked resources | [`notation destroy`](./destroy.md) |
| Run a Blood handler locally | [`sim`](./sim.md) |
| Build deployment artifacts | [`notation compile`](./compile.md) |
| Redeploy after edits | [`notation watch`](./watch.md) |
| Inspect records | [`notation dashboard`](./dashboard.md) |
| View the dependency diagram | [`notation viz`](./viz.md) |
| Query declarations as JSON | [`notation graph`](./graph.md) |

## Choose the project

The CLI looks for the package containing your working directory. When it finds both project files, it selects `notation.config.ts`. Use `--config package.blood` to select Blood explicitly. A path to a TypeScript config can have a custom filename.

Supply `--stage dev` or set `default_stage` on the app. `--stage=dev` has the same meaning.

## Choose the engine

For a live plan, deploy, destroy or watch, choose `--engine blood` or `--engine typescript`. The default is Blood. The language of the project determines how declarations are collected. The engine determines which implementation reconciles them. See [Moving from TypeScript](../core/moving-from-typescript.md).

## Choose the output

Plans and deployments print readable lines on a terminal and in CI. Outside CI, a pipe selects JSON. Set `--pretty` or `--json` for a predictable format. Build progress goes to standard error.

See [CLI flags](../reference/cli-flags.md) for the options each command accepts.
