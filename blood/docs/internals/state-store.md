# State store

Notation Deploy identifies every deployment as `<app>:<stage>` and reads, writes, removes, and locks records through the `State` effect service in `blood/packages/cli/state.blood`. Three layer implementations back the same engine: local SQLite, the shared Cloudflare coordinator, and a file-backed store for fake-cloud tests.

```mermaid [state backends]
flowchart TD
  ENGINE["Engine (plan / deploy / destroy)"] --> SVC["State service"]
  SVC --> SQL["State.Sqlite (bsqlite -> workflows.db)"]
  SVC --> SH["State.Shared (curl)"]
  SVC --> FILE["State.File (.notation/fake JSON)"]
  SQL --> DB["SQLite stores table"]
  SH --> WS["Remote coordinator (POST)"]
  FILE --> DISK["Atomic rename + .lock file"]
```

## State service and record format

The `State` service exposes the operations used by the planner, scheduler, and recovery code:

| Operation | Behavior |
| :--- | :--- |
| `missing_store()` | Reports the missing managed store name to a live plan |
| `upgrade()` | Upgrades resource IDs under the hold after approval |
| `records()` | Loads all resource records for the active deployment |
| `record(id)` | Returns a single record if present |
| `dependents(id, in_code, retired)` | Finds records that can block deletion |
| `write(record)` | Inserts or replaces one record by ID |
| `remove(id)` | Deletes one record by ID |
| `lock()` | Acquires exclusive access and returns an optional lease renewal interval |
| `renew()` | Refreshes the lease. A timer calls it |
| `confirm()` | Fails unless the run still has the lock. Called before each request that changes the cloud |
| `unlock()` | Releases the lock when the command finishes |

During deploy and destroy, `State.Cached` in `state_cache.blood` loads records under the lock and builds a dependency index on demand. Each change goes straight to the store. The cache updates after success and clears on a failed write or removal.

`Record` in `state.blood` uses the fields below. The store keeps the version separately. `records.blood` keeps unrecognised driver fields in `extra` on the current or retired instance and restores them at their original level on write. It drops the obsolete `groupId` and `groupType`.

| Field | Role |
| :--- | :--- |
| `id` | Logical resource identifier unique within the deployment |
| `type` | Provider resource type string |
| `kind` | Optional `"credential-source"` tag omitted for ordinary resources |
| `provider` | Owning TypeScript package name |
| `group` | Optional resource group lineage |
| `config` | Raw declaration config without generated physical names |
| `params` | Resolved input parameters sent to the provider |
| `output` | Outputs and credential markers returned by the provider |
| `dependsOn` | Optional dependency list distinguishing legacy omission from an explicit empty array |
| `recentUpdates` | Previous values and timestamps used to recognize delayed reads |
| `urls` | Public URLs that `status` can show without a provider call |
| `pendingUpdate` | Active update's target `dependsOn` list and modified `fields` |
| `pendingDelete` | The current instance may have been deleted. Check before reusing its outputs |
| `needsRead` | True after a create or update until a read completes |
| `lastOperation` | `creating`, `create`, or `update` marker |
| `lastOperationAt` | RFC 3339 timestamp of the last recorded operation |
| `retired` | Previous instances retained from create-first replacements |

`config`, `params` and `output` have a hash in place of each [sensitive value](./secrets-engine.md#sensitive-values).

An absent `dependsOn` field in an older record tells `Record.current_edges()` to fall back to declared edges, whereas an explicit empty array means the deployed resource had no dependencies.

`blood/packages/cli/durable.blood` implements the value codec shared with `@notation/durable`. Four `Conversion` modes handle JSON values crossing the boundary between SQLite and native providers:

- **`Literal`** – Wraps user objects containing a `$type` key inside `{"$type": "object", "value": ...}` so tagged codecs do not mistake them for durable dates or `undefined`.
- **`Plain`** – Unwraps literal objects for native providers and JSON plans. It omits undefined properties and writes undefined array entries as `null`.
- **`Read`** – Drops undefined object properties for built-in types. Custom TypeScript provider params and outputs keep their tags across calls and in storage.
- **`Sort`** – Sorts all object keys canonically before encoding writes to SQLite.

`provider_output()` preserves raw tagged dates returned by AWS IAM roles (`CreateDate`, `RoleLastUsed`) and API Gateway APIs (`CreatedDate`).

## Local SQLite store

`State.Sqlite` in `blood/packages/cli/sqlite.blood` defaults to `.notation/workflows.db` and honors `NOTATION_DATABASE_PATH`. It shares the `stores` table layout used by `@notation/durable`, storing columns for `instance_id`, `store_name`, `store_id`, `version`, and `state` with uniqueness on `(store_name, store_id)`. An insert assigns an `instance_id`. An update keeps that ID and increments the version.

| Store name | Example store ID |
| :--- | :--- |
| `notation/resource-state-v2` | `shop%3Adev:aws:lambda:checkout` |
| `notation/deployment-hold` | `shop:dev` |
| `notation/deployment-target` | `shop:dev` |

Only the colon inside the deployment prefix of a resource row is URL-encoded; the resource ID retains its colons. `record_states()` scans rows using a half-open range from `<prefix>:` to `<prefix>;` because `;` immediately follows `:` in ASCII, and ignores rows whose JSON state is `"null"`, which TypeScript inserts when reading an absent resource.

Connections open via `bsqlite.Database.open_rw()` with a 5,000 ms busy timeout. `lock()` creates parent directories, ensures `stores` exists, and acquires the hold inside `transaction_immediate()`.

State stored with older IDs is projected to the current IDs on read. A deploy or destroy upgrades it under the hold after approval. The new hold envelope contains `version: 2` and `lease`.

The local lease uses a 60-second duration (`LEASE_MILLIS = 60_000`) and a 15-second renewal interval (`RENEW_MILLIS = 15_000`). The Blood CLI stamps execution IDs with the `blood:` prefix.

In the same immediate transaction, `commit()` checks the execution ID, renews the lease and writes or removes a record. A mismatch stops the run. `read_hold()` treats a plain string `holder` value from pre-lease versions as expired. On the TypeScript side, `hold.when` checks for the `blood:` prefix and re-polls within 2 seconds because direct SQLite writes do not emit durable waiter notifications. A competing native deploy fails immediately while an unexpired hold exists rather than waiting for expiration.

## Local records behind a shared store

For a shared store, `main.blood` calls `check_local_copy()` during plan. For deploy, watch and destroy, `run_locked()` in `interrupt.blood` checks under the lock using the current records. If only the local database has records for this app and stage, the command stops. If both have records, it warns and uses only the coordinator.

## Shared state and fake file store

When a manifest configures `SharedState`, `main.blood` mounts `State.Shared` from `blood/packages/cli/shared_state.blood`. `access_state()` in `state_access.blood` finds the address and the token. Blood loads the token with `Sources` and connects directly to a pinned URL. With no URL, `deploy` looks up the Worker and can create it. Only TypeScript projects use `state access`. On `deploy --pretty` with an unpinned store, `confirm_store()` prompts on interactive non-CI terminals first. [State deploy](../cli/state-deploy.md) provisions or upgrades the Worker through the stateless Worker driver in `provision.blood`. Before upgrading, the CLI authenticates `/health` against the serving version. This also works with coordinators that refuse the new records API.

Each operation is a `POST` to `<url>/<URL-encoded deployment ID>`, which `curl` sends. The token is in the environment of `curl` and the body in its input, so neither is in the list of processes.

| Operation | Request | Behavior of the coordinator |
| :--- | :--- | :--- |
| `records` | | Returns all records with their versions |
| `lock` | `run` | Gives the lock a new ID, and returns the ID and the records |
| `write`, `remove` | `lock`, `id`, `expected`, `state` | Checks the lock and the expected version, changes the record, and renews the lease |
| `renew` | `lock` | Checks the lock and renews the lease |
| `target` | `lock`, `state` | Checks the lock, saves the AWS account and region of the stage, and renews the lease |
| `unlock` | `lock` | Checks the lock and releases it |

The coordinator in `packages/cloudflare/src/services/state.mjs` checks the lock ID and writes the record in the same transaction. Expiry allows another run to take over. Until then the same holder can renew. A refusal returns HTTP 409 with `busy`, `lost`, `changed` or `unknown`.

If a reply goes missing, Blood retries. A repeated lock request from the current run returns its lock ID. A repeated record write succeeds if the version advanced by exactly one and the saved bytes match.

A copy of a `lock` request can arrive after its run has finished, for example when Blood repeated the request. It then takes the lock for nobody, and other runs have to wait until the lease ends, for at most a minute. It can't write, because the lock has a new ID.

`State.File` in `state_file.blood` backs fake-cloud runs using a JSON file under `.notation/fake/`. It guards reads and writes with an in-process mutex, writes atomically through `<path>.new` and `rename`, and holds an operating system lock on `.<name>.lock` beside it, with no renewal timer. The lock ends with the process, so an interrupted deploy doesn't block the next one. It cannot exercise lease expiration or cross-engine coordination.

## AWS target

`check_aws_stage()` in `blood/packages/cli/aws_target.blood` compares the AWS account and region of the records with the current ones. `packages/reconciler/src/aws-target.ts` is its twin in TypeScript. `State.aws_target()` reads the saved row and `State.save_aws_target()` writes it under the lock, before the first change.

The coordinator returns `target` with the records, both for `records` and for `lock`. If the field is missing, the coordinator is too old, and a stage with AWS resources asks for an upgrade.

## Shipping the coordinator

After changing the coordinator or its dependencies, run `pnpm --filter @notation/cloudflare generate:coordinator` and commit `blood/notation-coordinator.mjs` and `blood/packages/cli/coordinator_bundle.blood` together. The Cloudflare package build compares the file byte for byte with `dist/services/runtime.mjs` and verifies the digest in the Blood source. Both engines compare those bytes with the modules of the serving Worker.

## Lock check before each change in the cloud

A run can fall asleep and wake up after another run took the lock. So both engines confirm the lock before each request that changes a provider, also between the requests of the same resource. With shared state, the lock counts as confirmed for 30 seconds after the engine sent a request that renewed the lease. After that, the engine renews the lease first. It takes the larger of the wall clock and the uptime, because either can stand still or be set back.

- **Blood** – The AWS and Cloudflare clients call `notation.Lock.confirm()` directly before they start `curl`, after they waited for credentials. `DeploymentLock` in `state_lock.blood` passes the call to `State.confirm()`.
- **TypeScript** – `guardChanges()` in `packages/reconciler/src/guard-changes.ts` checks the lock in `fetch`, and the AWS clients call `beforeChange()`.
- **TypeScript providers with the Blood engine** – The provider process asks with `{ "confirm": "<id>" }`, and Blood answers with a `resume` request. The answer can wait in the pipe behind another operation, so the process asks again if it arrives more than 15 seconds after the question.

A request that is already on its way can't be stopped. Check the provider before retrying an [unfinished create](../core/recovery.md#unfinished-creates).
