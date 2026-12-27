# Cloudflare provider

The native registry is `blood/packages/notation/cloudflare/resources.blood`. It maps the type stored by `@notation/cloudflare/resources` to the native schema and operations. The API client and the runtime of a deployed Worker have separate responsibilities.

## API transport

`cloudflare/client.blood` sends the account token through the environment and request bodies through standard input. A JSON reply can report failure even on HTTP 200. `ask_page` checks the status and envelope together and retains pagination metadata. `ask` extracts the result. A raw call can return the response body directly.

A 404 can refer to a missing dependency. The client also checks the Cloudflare error code before declaring the target absent. A rate limit or a temporary reservation of a recently deleted name can permit a bounded retry. A lost create response needs the [engine's lookup path](./recovery.md).

## Worker versions

`resources/worker_script.blood` checks the planned file hash. It can publish a JavaScript module or unpack a Blood module set with the loader and WebAssembly. A new version can inherit unchanged secrets from the serving version. After upload, the provider allows time for reads to reflect the new deployment.

The host script owns its [Durable Object classes](../providers/cloudflare/durable-objects.md). Before moving a namespace, deployment needs the previous host from the recorded-output snapshot. The transfer code looks up the source and checks the classes available in the account. An accidental missing namespace can mean data loss, so replacement checks run before writes.

## Container identity

`blood/packages/cli/containers.blood` expands a hosted container into an image and an application. Their IDs follow the namespace. The application depends on the hosting script. Moving the namespace changes the host dependency while retaining the image repository and the application's logical identity.

## Test boundaries

A simulated handler can exercise local binding logic. A compiled Worker in workerd checks JavaScript, WebAssembly and host calls. An API fixture can test requests and recovery. Only a deployment in a test account can verify the provider's actual permissions and rollout behaviour.
