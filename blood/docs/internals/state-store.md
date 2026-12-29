# State store

Notation Deploy identifies every deployment as `<app>:<stage>` and reads, writes, removes, and locks records through the `State` effect service in `blood/packages/cli/state.blood`. Three layer implementations back the same engine: local SQLite, the shared Cloudflare coordinator, and a file-backed store for fake-cloud tests.

```mermaid [state backends]
flowchart TD
  ENGINE["Engine (plan / deploy / destroy)"] --> SVC["State service"]
  SVC --> SQL["State.Sqlite (bsqlite -> workflows.db)"]
  SVC --> SH["State.Shared (notation state connect)"]
  SVC --> FILE["State.File (.notation/fake JSON)"]
  SQL --> DB["SQLite stores table"]
  SH --> WS["Remote coordinator (WebSocket)"]
  FILE --> DISK["Atomic rename + .lock file"]
```

## State service and record format

The `State` service exposes the operations used by the planner, scheduler, and recovery code:

| Operation | Behavior |
| :--- | :--- |
| `missing_store()` | Reports the missing managed store name to a live plan |
| `upgrade()` | Upgrades resource IDs under the hold after approval |
| `records()` | Loads all resource records for the active deployment |
| `write(record)` | Inserts or replaces one record by ID |
| `remove(id)` | Deletes one record by ID |
| `lock()` | Acquires exclusive access and returns an optional lease renewal interval |
| `renew()` | Verifies ownership and refreshes the lease before unguarded cloud calls |
| `unlock()` | Releases the lock when the command finishes |

`Record` in `state.blood` serializes directly to TypeScript's `StateNode` JSON contract in camelCase, renaming `kind` to `type` and `category` to `kind`:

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
| `needsRead` | True after a create or update until a read completes |
| `lastOperation` | `creating`, `create`, or `update` marker |
| `lastOperationAt` | RFC 3339 timestamp of the last recorded operation |
| `retired` | Previous instances retained from create-first replacements |

An absent `dependsOn` field in an older record tells `Record.current_edges()` to fall back to declared edges, whereas an explicit empty array means the deployed resource had no dependencies.

`blood/packages/cli/durable.blood` implements the value codec shared with `@notation/durable`. Four `Conversion` modes handle JSON values crossing the boundary between SQLite and native providers:

- **`Literal`** – Wraps user objects containing a `$$type` key inside `{"$$type": "object", "value": ...}` so tagged codecs do not mistake them for durable dates or `undefined`.
- **`Plain`** – Unwraps quoted `object` wrappers before passing inputs to native providers.
- **`Read`** – Drops object members whose value is `{"$$type": "undefined"}` when decoding records from SQLite.
- **`Sort`** – Sorts all object keys canonically before encoding writes to SQLite.

`provider_output()` preserves raw tagged dates returned by AWS IAM roles (`CreateDate`, `RoleLastUsed`) and API Gateway APIs (`CreatedDate`).

## Local SQLite store

`State.Sqlite` in `blood/packages/cli/sqlite.blood` defaults to `.notation/workflows.db` and honors `NOTATION_DATABASE_PATH`. It shares the `stores` table layout used by `@notation/durable`, storing columns for `instance_id`, `store_name`, `store_id`, `version`, and `state` with uniqueness on `(store_name, store_id)`. Each write generates a UUIDv7 `instance_id` via `new_id()`.

| Store name | Example store ID |
| :--- | :--- |
| `notation/resource-state-v2` | `shop%3Adev:aws:lambda:checkout` |
| `notation/deployment-hold` | `shop:dev` |

Only the colon inside the deployment prefix of a resource row is URL-encoded; the resource ID retains its colons. `record_states()` scans rows using a half-open range from `<prefix>:` to `<prefix>;` because `;` immediately follows `:` in ASCII, and ignores rows whose JSON state is `"null"`, which TypeScript inserts when reading an absent resource.

Connections open via `bsqlite.Database.open_rw()` with a 5,000 ms busy timeout. `lock()` creates parent directories, ensures `stores` exists, and acquires the hold inside `transaction_immediate()`.

State stored with older IDs is projected to the current IDs on read. A deploy or destroy upgrades it under the hold after approval. The new hold envelope contains `version: 2` and `lease`.

The local lease uses a 60-second duration (`LEASE_MILLIS = 60_000`) and a 15-second renewal interval (`RENEW_MILLIS = 15_000`). The Blood CLI stamps execution IDs with the `blood:` prefix.

```blood [blood/packages/cli/sqlite.blood]
let kept = db.transaction_immediate() { db =>
    let ours = match read_hold(mut db, deployment)? {
        .Some(holder) => holder.execution_id == execution,
        .None => false,
    }
    if ours {
        write_hold(mut db, row, deployment, execution)?
        if !sql.is_empty() {
            let _ = db.exec_params(sql, params)?
        }
    }
    ours
} catch { fault => fail unreadable(path, fault) }
```

If `kept` is false, `commit()` raises `EngineError { stop: true }` so the engine halts immediately. `read_hold()` treats a plain string `holder` value from pre-lease versions as expired. On the TypeScript side, `hold.when` checks for the `blood:` prefix and re-polls within 2 seconds because direct SQLite writes do not emit durable waiter notifications. A competing native deploy fails immediately while an unexpired hold exists rather than waiting for expiration.

## Shared state and fake file store

When a manifest configures `SharedState`, `main.blood` mounts `State.Shared` from `blood/packages/cli/shared_state.blood`. It spawns the TypeScript CLI with `state connect`, passes `--blood-state` (or `--url`/`--store` and `--config` for project tokens) plus `--deploy` when provisioning an unpinned store during `deploy`, and verifies the initial JSON line reports the expected `deploymentId`.

In `packages/core/src/orchestrator/serve-state.ts`, the TypeScript subprocess owns the WebSocket connection to the Cloudflare coordinator and runs `keepDeploymentHold` so the lease renews while the Blood engine waits on provider calls. It fetches all records once on `lock()`, caches each row's `version`, and checks version equality again before `updateFrom()` or `deleteFrom()`. On `deploy --pretty` with an unpinned store, `confirm_store()` prompts on interactive non-CI terminals before connecting. [State deploy](../cli/state-deploy.md) provisions or upgrades the Worker separately via `provision()`.

`State.File` in `state.blood` backs fake-cloud runs using a JSON file under `.notation/fake/`. It guards reads and writes with an in-process mutex, writes atomically through `<path>.new` and `rename`, and holds an operating system lock on `.<name>.lock` beside it, with no renewal timer. The lock ends with the process, so an interrupted deploy doesn't block the next one. It cannot exercise lease expiration or cross-engine coordination.
