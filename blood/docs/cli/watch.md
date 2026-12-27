# notation watch

Watch runs a deployment, watches the source files and deploys again when you save changes. In a Blood project the default target is the local preview.

## Follow an edit

From the shop, start a watcher for a development stage.

```sh [Terminal]
CLOUDFLARE_ACCOUNT_ID=local notation watch --stage dev
```

Change the timeout of the shipping Lambda in `infra/shop.blood`. Watch collects the declarations again and updates the local record. If an edit arrives during a deploy, watch finishes the active deploy before starting the next one.

## Watch a live stage

```sh [Terminal]
notation watch --stage dev --live
```

**Saving can change or delete cloud resources.** Use an isolated development stage. Provision an uninitialised [shared store](./state-deploy.md) first. Watch skips the drift checks of an ordinary deployment. Run a [live plan](./plan.md) separately when you need to compare the stage with the provider.

## Files and rebuilds

The Blood watcher follows the app and the workspace dependencies that it imports. It ignores Git-ignored paths, hidden files, `node_modules`, `dist` and zip archives. Restart it after changing the package configuration.

For a TypeScript project, the TypeScript compiler watches the bundle inputs. A successful rebuild lets the selected engine deploy the new artifacts. Stop the watcher before switching engines or starting another build in the same workspace.
