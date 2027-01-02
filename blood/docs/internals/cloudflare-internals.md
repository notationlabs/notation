# Cloudflare provider

Notation Deploy maps built-in `cloudflare/` resource types in `blood/packages/notation/cloudflare/resources.blood` to provider operations under `blood/packages/notation/cloudflare/resources/`. The deploy-time API client runs in the CLI over `curl`, separate from the JavaScript and WebAssembly runtime executed by deployed Workers.

## Dispatch and API transport

`Provider.Program` (`blood/packages/notation/cloudflare/provider.blood`) reads `CLOUDFLARE_ACCOUNT_ID` when evaluating declarations. During reconciliation, `Cloud.Live` in `blood/packages/cli/cloud.blood` strips durable tags with `provider_input()`, dispatches to `notation.cloudflare.create`, `find`, `read`, `update`, or `delete`, and handles two special hooks: `account_token.derive()` for token resolution and `account_token.roll()` for credential rotation.

`Client.Curl` (`blood/packages/notation/cloudflare/client.blood`) executes requests through `notation.run_curl()` (`blood/packages/notation/curl.blood`) against `https://api.cloudflare.com/client/v4`:

- **Token isolation** – Passes `--disable` to skip `~/.curlrc` and injects `authorization: Bearer {{CLOUDFLARE_API_TOKEN}}` through `--variable %CLOUDFLARE_API_TOKEN` and `--expand-header`.
- **Body piping** – Sends JSON payloads via `--data-binary @-` or multipart parts via `--form <name>=@-` and `--form <name>=<-` so secrets never enter the process argument list.
- **Pre-connect vs unknown faults** – Maps `curl` exit codes 2, 5, 6, 7, 35, and 60 to `.Refused` because Cloudflare never received the request. Other non-zero exits become `.Unknown`.

Cloudflare can report failure inside an HTTP 200 JSON body using `success: false`. `ask_page()` inspects both HTTP status and the JSON envelope while keeping `result_info` pagination metadata. `ask()` extracts `result`, and `api()` drops the Cloudflare error code for callers that need only `notation.Fault`. Calls with `raw: true` return the response body directly for endpoints such as KV values.

| Condition | Engine fault or action |
| :--- | :--- |
| Missing resource status and code | Returns `.NotFound` |
| Vectorize deleted index | Returns `.NotFound` |
| Workers route forbidden | Returns `.Refused` with zone token hint |
| Rate limit response | Tries up to 30 times, then returns `.Refused` even for HTTP 500 |
| Recently deleted R2 bucket | Retries while the deleted name cools down |
| Artifacts namespace activating | Retries while activating |
| Transient server error on read | Retries up to 30 tries |
| Any other server error | Returns `.Unknown` |

The client checks every error in a failed response for throttling, including responses with HTTP 200. If a write depends on a previous read, the caller repeats that read before retrying. For example, a KV create checks whether the key is still free and an R2 lifecycle change fetches the current rules. A rate limit is a rejection, so it does not trigger recovery of a possibly successful create.

The client maps HTTP 404 with a missing-resource code for the requested endpoint, plus HTTP 410 with code `3005` on `/vectorize/v2/indexes/`, to `.NotFound`. HTTP 403 on `/zones/.../workers/routes` fails with a zone token hint. Retryable conditions include HTTP 429, error code `971`, rate-limit messages, HTTP 409 with code `10073` during R2's 60-second name reservation, Artifacts namespace codes `10302`, `10305`, and `10306`, and HTTP 503 on `GET`. Retries honor the `retry-after` header, defaulting to 5 seconds and capping each wait at 60 seconds. Error code `12130` expands `error_chain` entries into the message. Requiring an explicit `is_missing` code on 404 prevents a missing dependency, such as a tail Worker, from looking like the target resource itself was deleted.

The client checks every error in a failed response for a rate limit. A throttle means the call made no change. If a previous call already created a Worker, failure to upload its version still leaves the create unfinished. When a PUT depends on a read, `once()` lets the caller repeat that read before trying again. This protects KV keys, R2 lock rules and lifecycle changes made by other writers during the wait.

## Generated resources

`@notation/codegen` writes some resources from the same decisions as their TypeScript classes, such as the [Tunnels](../providers/cloudflare/tunnels.md) resources. `blood/packages/notation/cloudflare/resources/generated.blood` lists them. They call Cloudflare with the generated SDK in `blood/packages/blueprints`, which has only the calls that they make. The layer `Client.Blueprints` sends the SDK's requests through `Client`, so they get the same token handling, deploy lock and retries as the other resources.

The SDK finds an error's meaning in the blueprint of the call, from its status, code and message. `fault()` in `blood/packages/notation/cloudflare/blueprints.blood` turns it into a `notation.Fault`.

Some blueprints list errors that go away after a while, such as a create that fails until another resource is ready. The generated operation then makes the call through `with_retries()` or `create_with_retries()` in the same file. They wait 10 seconds between attempts and give up after 30, as the TypeScript engine does. A create is made again only if the failed call made nothing. After a server error, that is known only if the blueprint says so, and the create otherwise fails with `.Unknown`. Both functions leave out the errors that `Client.Blueprints` has already repeated, so the two limits don't multiply.

Deploy saves the params as JSON. For a param with a list, a map or an object, such as the `action` of an [AI Gateway policy](../providers/cloudflare/ai-gateway.md#policies), the generated file has functions that convert it to the SDK's types and back. They use `blood/packages/notation/cloudflare/nested.blood`, which refuses a value of the wrong type before the call.

## Safe named creation

Queues and KV namespaces receive provider-assigned IDs on creation. `create_named()` in `blood/packages/notation/cloudflare/resources/create_named.blood` protects against adopting an unrelated resource with the same name:

1. Calls `find()` before `POST` and fails with the conflict fault if any resource already uses that name.
2. Sends the create request and returns the assigned ID immediately on success.
3. On an `.Unknown` failure or missing ID in a 200 reply, polls `find()` up to 5 times with a 1-second delay. It accepts a match during that window. Queue consumers must also match the requested type and Worker script. A concurrent writer that creates an identical resource during that window is indistinguishable.

A later deploy never calls `find()` for these types because it cannot tell whether an existing name belonged to the lost request or another team. For general lost-create reconciliation semantics, see [Recovery](./recovery.md).

## Worker versions and secret inheritance

`worker_script.blood` uses both `/workers/workers` for script settings and `/workers/scripts` for deployments and references. Before uploading, `read_code()` verifies the archive SHA-256 against `CodeSha256`. A JavaScript bundle uploads as a single module, while a Blood `.modules.json` bundle unpacks its validated JavaScript entry and WebAssembly module list.

- **Secret inheritance** – When `for_write()` in `blood/packages/cli/credentials.blood` passes `null` for an unchanged secret, `secret_bindings()` checks the serving version's secret names and emits `{ type: "inherit", name, version_id }` only when that secret still exists. It does the same for each live secret that is neither in the code nor in the state, such as one from the dashboard. A secret that the state has but the code doesn't is left out, which deletes it. On reads, `missing_secrets()` restores each present secret's `$$credential` marker so drift detection catches deletions without storing plaintext. See [Secrets Engine](./secrets-engine.md) for credential binding rules across Workers, R2 Catalog, and Secrets Store.
- **Gradual rollout guard** – `check_rollout()` fetches `/deployments` before updating and fails `.Refused` if traffic is split across versions or below 100 percent.
- **Read-after-write settling** – `wait_for()` polls the Worker and deployments list using pauses of 1, 2, 4, 8, and 5 seconds until the uploaded version serves traffic. Updates change settings via `PATCH` before uploading the version so a refused setting leaves live code untouched.
- **Reference-checked deletion** – On dependency codes `10142`, `10064`, or `100109`, `delete()` queries `/references` and `/workers/tails/by-consumer/` and retries with `?force=true` only when every referencing Worker belongs to the current deployment's `dependents` list and no Pages project references the script.

## Durable Object namespaces and transfers

`namespace_changes.blood` protects stateful objects using the previous deploy's recorded outputs, not the desired config. A deploy cannot set `protect: false` and drop the namespace in the same run. `check_namespaces()` rejects deleting a protected namespace, replacing a namespace ID in place, moving a namespace while renaming its class, or reusing a class name before its previous owner releases it.

```mermaid [Two-step Durable Object namespace transfer]
sequenceDiagram
  participant E as Deploy engine
  participant A as Cloudflare API
  E->>A: List namespaces (skip previews, verify SQLite)
  E->>A: POST destination version (expecting-transfer, class unbound)
  E->>A: PATCH origin settings (transferred_to destination)
  E->>A: POST destination version (bind and export sqlite class)
```

`transfers.blood` paginates `/workers/durable_objects/namespaces` up to 100 pages of 1,000 items, ignores preview namespaces, and checks that every namespace on the origin Worker uses SQLite. If an unmanaged script matches a missing Worker's generated `<nameBody>-<8 hex>` pattern, the move fails `.Refused` rather than transferring from the wrong owner. On the origin `PATCH`, non-moving classes are re-declared explicitly with `storage: "sqlite"` so Cloudflare preserves them.

See [Durable Objects](../providers/cloudflare/durable-objects.md) for the user-facing migration sequence.

## Container build and rollout pipeline

`blood/packages/cli/containers.blood` expands each hosted container into a `ContainerImage` (`container:<ns.id>:image`) and a `ContainerApplication` (`container:<ns.id>`) whose application name hashes `[app, stage, ns.id]`. Moving the namespace to another Worker updates the application's group and `ScriptName` dependency while preserving the repository and logical IDs.

```mermaid [Container image build and push]
flowchart TD
  HASH["build_context.blood SHA-256 tag"] --> CHK{"Matches planned Tag?"}
  CHK -- "no" --> FAIL["Fail .Refused"]
  CHK -- "yes" --> BUILD["docker build --load (linux/amd64)"]
  BUILD --> TEMP["Create temp Docker config dir"]
  TEMP --> LINK["Symlink contexts and pin empty auths"]
  LINK --> LOGIN["docker login --password-stdin"]
  LOGIN --> PUSH["docker push (retry 429)"]
  PUSH --> CLEAN["Remove temp config dir"]
```

- **Deterministic context tag** – `build_context.blood` computes a 32-hex SHA-256 over `linux/amd64`, sorted build arguments, the Dockerfile, and every entry under the build context except `.git`. Each field is length-prefixed with `<len>:`. File modes and symlink targets enter the hash, including files excluded by `.dockerignore`.
- **Isolated registry login** – `container_image.blood` requests 15-minute registry credentials and writes a temporary Docker `config.json` setting `currentContext` and an empty `auths["registry.cloudflare.com"]` entry to bypass the system keychain. Reads check the manifest digest with `HEAD` using `Authorization: Basic` for `v1:<password>`, because Cloudflare accepts `v1` over HTTP while issuing a separate username for Docker.
- **Push fault handling** – Docker `429` responses retry up to 30 times at 5-second intervals. Network timeouts and `5xx` gateway errors map to `.Unknown` through `lost_contact()`, and other failures map to `.Refused`.
- **Rollout clearing** – Cloudflare merges rollout targets, so `rollout_target()` in `rollout.blood` fills removed fields with explicit defaults: empty `environment_variables`, empty `network`, `instance_type: "lite"`, `vcpu: 0.0625`, `memory_mib: 256`, and `disk: { size_mb: 2000 }`.

The `notation.cloudflare.container_application` validators reject `vcpu` below 1.0, mixing `instance_type` with `vcpu` or `memory_mib`, disks smaller than 512 MB, and regions outside the selected jurisdiction before any API write runs.
