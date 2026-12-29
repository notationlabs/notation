# notation compile

`notation compile` builds your deployment declarations and function artifacts without deploying them. Because Notation Deploy evaluates the declaration program for the selected stage, the active stage and environment still determine what gets built.

## Usage

Run `notation compile` from your project root:

```sh [Terminal]
notation compile
```

Pass `--stage` or `--config` to compile for a non-default stage or project file:

```sh [Terminal]
notation compile --stage dev
notation compile --config package.blood --stage prod
```

## Options

| Option | Behavior |
| :--- | :--- |
| `--config <path>` | Load a specific `package.blood` or TypeScript config file |
| `--stage <name>` | Evaluate declarations for the named stage |

If neither `--stage` nor `default_stage` is set, `compile` exits with an error. `compile` does not accept `--json`, `--pretty`, `--no-compile`, `--concurrency`, `--no-drift-detection`, `--credential`, `--replace`, or `--override-loss-protection`.

## Build targets

`compile` builds each target declared by the app and writes generated file resources:

| Target | Output |
| :--- | :--- |
| Infrastructure | Compiled declaration program `infra.bin` |
| Blood Lambda | Linux executable `bootstrap` for each function |
| Blood Worker | WebAssembly module and JavaScript wrapper in `.modules.json` |
| Durable Object | Shared into the hosting Worker module bundle |
| TypeScript bundle | Modules built by the installed TypeScript tooling |

Building infrastructure requires Blood and a native C toolchain. Building a Blood Lambda cross-compiles for `aarch64-unknown-linux-gnu` using Clang and Zig via a generated linker script. Building a Blood Worker requires a WebAssembly linker such as `wasm-ld` and targets `wasm32-unknown-unknown`. Building TypeScript bundles requires Node and the `@notation/cli` package tools.

## Generated files

For a Blood project, `compile` writes its outputs under `.notation/build/`:

```text [.notation/build/]
.notation/build/
├── infra.bin
├── linux-cc
├── <lambda-id>.zip
├── <lambda-id>/
│   └── bootstrap
├── <worker-id>.wasm
└── <worker-id>.modules.json
```

Temporary generated source directories under `.notation/` are removed once the build finishes. Deployments hash `bootstrap` and `.modules.json` with SHA-256 to detect code changes. Blood packages each `bootstrap` in `<lambda-id>.zip` and each `notation.zip` input in `<sourceFilePath>.zip`. Both engines use this packager for Blood apps.

Keep existing archives when upgrading. With unchanged inputs, `compile` keeps a matching archive and `deploy` leaves the function alone. If you start with a clean checkout, the plan can show `drift-recreate` for a missing ZIP. The rebuilt archive can differ from the older packager's output. Lambda then receives a code upload once. Further rebuilds with the same file name, bytes and entry permissions produce the same ZIP.

Preview commands without `--live` write their declaration program to `.notation/inspect.bin` so a preview never overwrites the `infra.bin` used by `--no-compile`.

## Reusing a build

After compiling for the intended environment, reuse the build in [`notation graph`](./graph.md) or a live [`notation deploy`](./deploy.md):

```sh [Terminal]
notation compile --stage prod
notation deploy --stage prod --live --no-compile
```

| Command | Behavior |
| :--- | :--- |
| `notation graph --no-compile` | Reuses `infra.bin` and runs it for the selected stage |
| `notation deploy --live --no-compile` | Reuses `infra.bin` and existing function artifacts |
| `notation plan` | Has no `--no-compile` flag |
| `notation watch` | Rebuilds on every edit and has no `--no-compile` flag |

Keep `infra.bin`, each Lambda’s `bootstrap` and each Worker’s `.modules.json` together. Deploy can rebuild a missing Lambda ZIP from the compiled executable. Recompile after editing any handler or dependency.

## Workspace setup

When Blood builds generated Lambda or Worker programs, your `workspace.blood` must include both the app folder and its generated program directories as members, as shown in [Module boundaries](../reference/module-boundaries.md). Do not run two builds in the same Blood workspace at the same time.

If `--config` points to a TypeScript config file such as `notation.config.ts`, `notation compile` forwards `compile --config <path>` to `@notation/cli`. It does not forward `--stage` for this build.
