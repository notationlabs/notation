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

Install the planned version of `@notation/cloudflare`, check the Worker name and origin, and run the same command. Ordinary app deploys use the pinned origin directly.

If the CLI reports that the store is too old, let the active deploys of every stage finish, and then upgrade the existing Worker. The CLI needs a coordinator that checks the lock of a deployment on each write. Keep the same URL and token so both engines continue to see the same resources. For an unmanaged store, ask the operator to upgrade it.

**Run only one store deployment at a time.** The operation bootstraps the deployment lock itself, so it takes no app lock. `--stage` selects the project settings. Several stages can still share the same Worker.

For automation, `--json` returns an object with the verified `url`. Use `--pretty` for terminal output or `--config <file>` to select a different config.

## If the store is missing

A configured URL identifies an existing store. Check the account, name, endpoint and token before retrying. Pointing at an empty store leaves the previous deployment history behind. [Destroy](./destroy.md) removes tracked app resources and leaves the store available.
