# Watch runner

Notation Deploy runs `notation watch` in two modes depending on the project front end. Native Blood packages use the file-watching loop in `blood/packages/cli/watch.blood`, while TypeScript configs delegate file watching and compilation to the TypeScript CLI.

```mermaid [native watch loop]
flowchart TD
  PATHS["watch_paths() via blood pkg info"] --> OPEN["Watch.open (coalesce 50ms)"]
  OPEN --> RUN["once(request, wanted)"]
  RUN --> WAIT["next_batch(1000ms) + take_overflow()"]
  WAIT --> EMPTY{"Events or overflow?"}
  EMPTY -- "no" --> WAIT
  EMPTY -- "yes" --> PKG{"package.blood touched?"}
  PKG -- "yes" --> EXIT["Fail and require restart"]
  PKG -- "no" --> RELOAD["declared()"]
  RELOAD -- "compile error" --> LOG["Print error"] --> WAIT
  RELOAD -- "ok" --> ID{"app/stage/state unchanged?"}
  ID -- "no" --> EXIT
  ID -- "yes" --> RUN
```

## Native Blood watch loop

`watch_paths()` reads the root app name via `notation.host.package_name()` and walks upward looking for `workspace.blood`, falling back to `.` when no workspace file exists. From the root, it performs a breadth-first traversal calling `blood pkg info` for each package and attaches only workspace dependencies:

```blood [blood/packages/cli/watch.blood]
while i < names.len() {
    let name = names[i].clone()
    i += 1
    let json = command("blood", ["pkg", "info", name.clone(), "--json"])?
    let info = std.json.decode<PackageInfo>(json.trim()) catch {
        std.json.Bad { .. } => fail EngineError { message: "blood pkg info could not describe $name" },
    }
    if info.source.kind != "workspace" {
        continue
    }
    paths.push("$root/${info.source.path}")
    for dependency in info.deps {
        if !names.contains(dependency) {
            names.push(dependency.clone())
        }
    }
}
```

Because non-workspace packages and unrelated workspace apps are never added to the queue, editing a sibling app does not redeploy the watched stage.

`watch_app()` opens the OS file watcher with these `watch.Config` values:

| Setting | Value |
| :--- | :--- |
| `ignore` | `.*`, `node_modules`, `dist`, and `*.zip` |
| `coalesce_ms` | `50` ms event coalescing window |
| `gitignore` | `true` to honor repository ignore rules |

Dot-path exclusion covers `.notation`, preventing state-database writes and compiled artifacts from feeding back into another deploy. Between deploys, the loop polls `next_batch()` with a 1,000 ms timeout and checks `take_overflow()`.

Each iteration executes `once(request, wanted)` to completion before reading the next batch, guaranteeing that two deploys never overlap. Errors from `once()` are printed without stopping the watcher. Buffer overflows reported by `take_overflow()` break out of the wait loop and trigger re-evaluation just like ordinary file events.

Each batch gets a heading with the time and up to three filenames. The native engine reviews the changes before applying them. If a change would lose data, the CLI prints the affected IDs and a separate `notation deploy` command, then waits for the next batch. The watcher never approves the change itself.

## Restart boundaries

Whether watch continues depends on what changed and when the build failed.

| Condition | Action |
| :--- | :--- |
| Package manifest edited | Exits immediately when any event path ends with `/package.blood` |
| Deployment identity changed | Exits when `app`, `stage`, `state`, or `stateless` differs from the initial manifest |
| Initial declaration build fails | Exits before the first deploy. Fix the error and restart watch |
| A later build fails | Prints the error and waits for another edit |

## TypeScript delegation and drift

Deploy routes watch commands based on the active project config and `--engine` flag:

| Mode | Command behavior |
| :--- | :--- |
| TypeScript config with the TypeScript engine | The TypeScript CLI watches, builds and deploys |
| TypeScript config | `watch_typescript()` invokes the TypeScript CLI with `watch --blood-cli <self_path> --config <config>` |
| Blood on TypeScript engine | `run_typescript()` pipes `provider_graph` output into `deploy --json --blood-manifest` when `--engine typescript` is set |
| Native Blood stateful | Runs `once()` directly with `detect_drift` forced to `false` |
| Native Blood stateless | Reads the destinations again on each change without opening state |

For TypeScript configs on the Blood engine, `watch_typescript()` passes `--stage` when set so the TypeScript watcher tracks Rolldown bundle inputs, including linked workspace packages, and spawns the Blood executable after each successful build. For Blood projects passing `--engine typescript`, `run_typescript()` appends `--no-drift-detection` unless the app is stateless.

`main.blood` sets `options.detect_drift` to `false` for `watch` commands to skip routine drift checks. Recovery reads still run. The [TypeScript watcher](../../../docs/internals/watch-runner.md) handles new runtime directories and has its own 500 ms deploy timer. Running a live [plan](../cli/plan.md) still compares deployed state with the cloud. Stop watch before switching between front ends so queued edits cannot apply stale declarations.
