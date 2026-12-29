# notation state deploy

Provision the [managed state store](../core/state.md) before the first plan, or upgrade its Cloudflare Worker after updating `@notation/cloudflare`. The store holds the deployment history for all the stages that use it.

## Before you start

- Configure `state` with `cloudflare.stateStore`. The command requires a managed store.
- Set the Cloudflare account ID and API token, and check that the account has a `workers.dev` subdomain.
- Give the store an explicit token source. Keep the token private. Everyone who can read it has access to the deployments on that coordinator.

## Create the store

Run the command once for the app.

```sh [Terminal]
@pm.run("notation", "state deploy")
```

The CLI looks up the store by Worker name. On first creation, a writable token source can save a generated value. If the Worker already exists, supply its original token. The CLI verifies the endpoint and saves the URL in an inline configuration it recognises. When it prints a change for you, add the URL to the same `stateStore` call.

Commit the URL and keep the token in the configured secret source. Another machine needs both to work with this deployment.

## Upgrade the runtime

When upgrading from v0.40.0, even `notation plan` needs the new coordinator. App commands never upgrade the Worker.

**From v0.40.0 or earlier, upgrade to v0.41.0 before a later version.** Later versions can't open a store that v0.40.0 or earlier used last. Follow the steps below with v0.41.0, and run `notation plan` for every stage that shares the store. If you skipped v0.41.0, the store stops with an error and its data stays as it was. Run `notation state deploy` with v0.41.0 to go on.

1. Pause CI and stop watchers. Let deployments and destroys in every stage finish.
2. Update the CLI and the app’s Notation packages together on all machines. Include `@notation/cloudflare`, which supplies the coordinator.
3. Check the Worker name and keep the same URL and token. Run `notation state deploy` once. For an unmanaged store, ask the operator to [update the Worker bundle](../providers/cloudflare/workers.md#state-coordinator).
4. Run `notation plan` for each stage.
5. Deploy each stage, then restart CI and watchers. The first deploy or destroy of a stage [renames its resource IDs](../core/state.md#upgrading-from-v0400).

Until a stage has had its first deploy with the new CLI, the v0.40.0 TypeScript CLI can still change it, without the new checks before provider calls. Running `state deploy` with the old packages can also reinstall the old coordinator for every stage. If that happens, pause deployments again and repeat the upgrade with the updated packages.

**Run only one store deployment at a time.** The operation bootstraps the deployment lock itself, so it takes no app lock. `--stage` selects the project settings. Several stages can still share the same Worker.

For automation, `--json` returns an object with the verified `url`. Use `--pretty` for terminal output or `--config <file>` to select a different config.

## If the store is missing

A configured URL identifies an existing store. Check the account, name, endpoint and token before retrying. Pointing at an empty store leaves the previous deployment history behind. [Destroy](./destroy.md) removes tracked app resources and leaves the store available.
