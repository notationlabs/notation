# Watch runner

Watch runs a deployment and waits for edits. The language of the project determines which compiler knows the input files. The selected engine applies each completed build.

## Blood packages

In `blood/packages/cli/watch.blood`, `watch_paths` locates the workspace and follows the app's package dependencies. Changes in an unrelated app should never deploy the watched stage.

The watcher respects Git ignore rules and excludes dot paths, `node_modules`, `dist` and ZIP files. A 200 ms coalescing interval combines related writes. Generated files under `.notation` cannot trigger the next deployment.

`watch_app` records the initial app, stage, state and stateless setting. Each deployment finishes before the loop reads another batch. A buffer overflow also triggers reevaluation. If a saved file fails to compile, the watcher reports the failure and waits for a later edit. Changing `package.blood` or switching deployment identity requires restarting the watcher.

## TypeScript projects

The TypeScript watcher follows bundle inputs, including imports in linked packages. When the native engine is selected, it gives the TypeScript watcher its executable path. The watcher can then invoke that engine after a successful build. With the TypeScript engine selected, the installed CLI manages the deployment.

## Drift

Watch disables routine drift detection to reduce remote reads while editing. A [live plan](../cli/plan.md) still compares the deployed stage with the cloud. Stop watch before switching a project between front ends so a queued edit cannot deploy the previous declarations.
