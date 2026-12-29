# Architecture

Notation Deploy separates the front end that evaluates declarations from the engine that reads state, plans changes, and calls providers. In Blood, effect services and layers in `blood/packages/cli/` enforce that separation so the same engine can reconcile Blood apps, TypeScript apps, and mixed-language extensions.

## Service dependency graph

`main.blood` wires five core effect services plus the optional `Provider` bridge before handing control to the planner or reconciler:

```mermaid [Blood CLI service graph]
flowchart TD
  MAIN["main.blood (start / once / run)"] --> FE["FrontEnd"]
  MAIN --> CLOUD["Cloud"]
  MAIN --> STATE["State"]
  MAIN --> CREDS["Credentials"]
  MAIN --> PROG["Progress"]
  FE --> FE_B["FrontEnd.Blood"]
  FE --> FE_TS["FrontEnd.TypeScript"]
  FE --> FE_EXT["FrontEnd.Extended"]
  CLOUD --> C_LIVE["Cloud.Live"]
  CLOUD --> C_FAKE["Cloud.Fake"]
  CLOUD --> C_PROV["Cloud.Providers"]
  STATE --> S_SQL["State.Sqlite"]
  STATE --> S_SH["State.Shared"]
  STATE --> S_FILE["State.File"]
  FE_TS --> PROV["Provider (stdio child)"]
  FE_EXT --> PROV
  C_PROV --> PROV
  C_LIVE --> AWS["blood/packages/notation/aws"]
  C_LIVE --> CF["blood/packages/notation/cloudflare"]
```

Each service isolates one boundary of a deployment run:

| Service | Responsibility |
| :--- | :--- |
| `FrontEnd` | Evaluates declarations, builds function code, resolves parameters, and runs deferred checks |
| `Cloud` | Exposes resource schemas and executes provider CRUD, find, derive, and rotate operations |
| `State` | Stores deployment records and manages the deployment lease |
| `Credentials` | Holds credential versions for one run and loads values during writes |
| `Progress` | Serializes decisions, lifecycle events, warnings, and build diagnostics |
| `Provider` | Relays JSON requests to an external TypeScript graph or provider subprocess |

Implementations live in `front_end.blood`, `cloud.blood`, `providers.blood`, `sqlite.blood`, `shared_state.blood`, `state_file.blood`, `credentials.blood`, and `progress.blood`. The SDK under `blood/packages/notation/` defines declarations (`Infra`, `Manifest`, `Resource`), while provider submodules under `aws/` and `cloudflare/` execute API calls against resolved `notation.Instance` values.

## CLI dispatch and project scoping

`main()` calls `std.sys.Process.ignore_sigpipe()` first so a closed log reader cannot kill a process between a cloud write and its matching state write. It splits `--flag=value` flags with `arguments()` so assignments like `--credential=id.key@hash=VAR` survive unchanged, then resolves the project root with `project_dir()`.

When invoked from a subdirectory, `project_dir()` walks upward looking for `notation.config.ts` or `package.blood` and stops at `package.json`. If the root differs from the working directory, `in_project()` re-spawns `std.sys.Process.self_path()` inside that root using `foreground()` so `stdin` stays inherited for `graph` requests, and converts any relative `NOTATION_DATABASE_PATH` to an absolute path.

`start()` selects a `BuildMode` from the command and flags before mounting layers:

| Mode | Behavior |
| :--- | :--- |
| `.Inspect` | Compiles declarations to `.notation/inspect.bin` for previews without overwriting deployable output |
| `.Compile` | Compiles declarations to `.notation/build/infra.bin` and builds function code |
| `.Reuse` | Skips compilation and re-executes the existing `.notation/build/infra.bin` with the active stage |

`choose_output()` runs before `start()` and sets pretty or JSON output for `plan`, `deploy`, `destroy`, and `state deploy`.

## Execution paths

`once()` selects the state store and engine, `run()` conditionally layers `FrontEnd.Extended` and `Cloud.Providers` for installed provider packages, `run_with_credentials()` opens `Credentials.Session`, and `execute()` runs the requested command:

```mermaid [execution routing]
flowchart TD
  START["start()"] --> TS_CHK{"Config is TS?"}
  TS_CHK -- "yes" --> TS_FE["FrontEnd.TypeScript + Cloud.Providers"]
  TS_CHK -- "no" --> BL_FE["FrontEnd.Blood"]
  BL_FE --> ONCE["once()"]
  TS_FE --> ONCE
  ONCE --> ENG{"--engine typescript?"}
  ENG -- "yes" --> RUN_TS["run_typescript() via --blood-manifest"]
  ENG -- "no" --> SL{"stateless?"}
  SL -- "yes" --> SL_RUN["FrontEnd.deploy_stateless()"]
  SL -- "no" --> ST{"State backend"}
  ST -- "fake" --> S_FILE["State.File (.notation/fake/)"]
  ST -- "shared" --> S_SH["State.Shared (curl)"]
  ST -- "sqlite" --> S_SQL["State.Sqlite (workflows.db)"]
  S_FILE --> RUN["run, run_with_credentials, execute"]
  S_SH --> RUN
  S_SQL --> RUN
```

Four cross-language modes fall out of this wiring:

- **Native Blood stateful** – `FrontEnd.Blood` builds code, `Cloud.Live` or `Cloud.Fake` handles built-in types, and the Blood engine reconciles against SQLite, shared state, or `.notation/fake/<app>--<stage>.json`.
- **Blood with installed TypeScript providers** – `run()` detects resources with a non-empty `provider` field, or live orphan records whose `kind_of()` returns `.None`, and wraps `FrontEnd.Extended` and `Cloud.Providers` around `notation graph --blood-manifest --providers`.
- **TypeScript app on the Blood engine** – `FrontEnd.TypeScript` keeps `notation graph --config ... --providers` open as a child process while the Blood engine plans and reconciles.
- **Blood front end on the TypeScript engine** – Passing `--engine typescript` calls `run_typescript()` in `typescript.blood`, piping `provider_graph(wanted)` into `node_modules/.bin/notation <cmd> --blood-manifest`.

For a TypeScript app, `check_classes()` refuses changes to built-in operations and rules that the native engine would skip. `check_record_classes()` also checks orphan records for built-in types managed by other packages. See [which changes require the TypeScript engine](../core/moving-from-typescript.md#classes-that-change-a-built-in-type).

Stateless apps skip `State`. For built-in resources, Blood orders the declarations by dependency and keeps outputs in memory for the current deploy or watch pass. A Blood app with custom TypeScript drivers uses `notation graph --blood-stateless` so the drivers can share their graph.

## Cross-language contracts

Both engines exchange state and declarations through four shared contracts rather than matching scheduler internals:

| Contract | Role |
| :--- | :--- |
| `Manifest` | Carries app, stage, state config, resources, functions, and Durable Object namespaces |
| `Record` | Mirrors TypeScript `StateNode` JSON fields including `config`, `params`, `output`, and `retired` |
| `provider_graph` | Strips derived fields and maps output refs into named `dependencies` for TypeScript classes |
| `Hold` | Coordinates exclusive deploys in `notation/deployment-hold` with a 60s lease and 15s renewal |

In `config.blood`, `provider_config()` uses `dependency_fields()` to pull output targets out of fields such as `Role`, `CodeFilePath`, and `BucketName`, then removes derived fields such as `CodeSha256`, `MainModule`, and `AccountId` so TypeScript `deriveParams` receives the original input config. The `blood:` execution ID is in the deployment hold. Both engines use the same [resource keys](./state-store.md#local-sqlite-store).

To verify parity after changing normalization or planning, plan the same declarations with both engines, apply with one, confirm a live plan with the other shows no unexpected changes, then edit one mutable field and repeat in reverse.
