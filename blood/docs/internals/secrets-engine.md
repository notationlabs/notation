# Credentials in the engine

Notation Deploy keeps plaintext secrets out of state records, plan output, and error messages by exchanging versioned `$$credential` markers between the planner, source sessions, and provider calls. Reusable credential sources and one-time issued tokens share the same marker format implemented in `blood/packages/cli/tokens.blood` and `blood/packages/cli/credentials.blood`.

```mermaid [credential lifecycle]
sequenceDiagram
  participant Engine as Blood engine
  participant Session as Credentials.Session
  participant Child as graph --sources
  participant Cloud as Cloud provider
  Engine->>Session: prefetch(independent sources)
  Session->>Child: op: prefetch
  Engine->>Session: read(source, record, plan)
  Session->>Child: op: read
  Child-->>Session: revision outputs + $$credential marker
  Note over Engine: Plan and State store only the marker
  Engine->>Cloud: for_write() loads value for changed paths
  Session->>Child: op: load (non-plan only)
  Child-->>Session: plaintext value
  Cloud-->>Engine: fault (if rejected)
  Engine->>Engine: scrub_fault() replaces value with [redacted]
```

## Credential markers and source session

A credential marker carries `resource`, `name`, and `version` inside a `$$credential` object. `check_records()` rejects malformed markers stored in state before planning or applying. `validate_secrets()` restricts credential references to accepted binding fields: `WorkerScript.Secrets`, `R2Catalog.Token`, `SecretsStoreSecret.Value`, and `LambdaFunction.Environment.Variables`.

`Credentials.Session` in `credentials.blood` keeps an in-memory `Held` map keyed by JSON-encoded `[id, name]`, recording the active `version` and an optional native plaintext `value`. When a command reads sources and `Cloud.from_graph()` is false, `open_sources()` spawns `notation graph --sources`. When `Cloud.from_graph()` is true, `source_request()` forwards `op: "source"` messages over the existing provider bridge instead.

| Request | Purpose |
| :--- | :--- |
| `prefetch` | Batches independent sources before planning or applying |
| `read` | Validates source params, reads revision metadata, and returns markers and warnings |
| `load` | Redeems a versioned marker for its plaintext value during a deploy write |
| `pass` | Sends an explicit `--credential` target to a graph provider and returns its marker |
| `bind` | Passes a native token value to a graph provider before writing a consumer |
| `reveal` | Reads a held graph-provider credential value when a native resource binds it |

In `packages/core/src/orchestrator/serve-sources.ts`, each child session owns one `executionId`. During `read`, it registers a `load()` closure keyed by `[id, "value", version]` only when `plan` is false. Calling `load_credential()` with a missing or superseded version fails rather than returning a different version's secret. Source warnings returned by `read` emit `reconciler.source.warning`.

`apply_source()` renews the lease before calling `read_source()`, writes the record with `category: "credential-source"`, and skips the write on `Noop` when `group`, `provider`, and `depends_on` are unchanged.

`prefetch_sources()` skips sources with non-empty `depends_on` or unresolved params in native mode. When `Cloud.from_graph()` is true, it forwards the full `recorded_outputs` map once because the graph session already holds every declaration.

## Issuance, rotation, and consumer refresh

One-time credentials issued by resources behave differently from sources because providers return the plaintext value only once:

- **Capture at creation** – `creation_output()` strips `Value` from `cloudflare/tokens/AccountToken`, generates a UUIDv4 version in `hold_token()`, saves the plaintext inside `Credentials.Session`, and stores only the marker in `record.output`. Graph-provider credentials record only the marker with `value: .None`.
- **Path-sensitive comparison** – `changed_tokens()` compares markers at the exact same object path and list index so moving a reference forces a fresh value instead of silently reusing an unrelated binding.

```blood [blood/packages/cli/tokens.blood]
priv fn changed_tokens(value: std.json.Value, old: std.json.Value, mut out: Vec<Credential>) {
    if credential_of(value) is .Some(ref) {
        if (version_of(value).is_empty() || !notation.same(value, old)) && !out.contains(ref) {
            out.push(ref.clone())
        }
        return
    }
    match value {
        .Object { keys, values } => {
            for index in 0..keys.len() {
                changed_tokens(values[index], old.get(keys[index]) ?? .Null, mut out)
            }
        },
        .List { items } => {
            let before = notation.items(old)
            for index in 0..items.len() {
                changed_tokens(items[index], before.get_cloned(index) ?? .Null, mut out)
            }
        },
        _ => (),
    }
}
```

`plan_rotations()` runs after `display_order()`, updates `rotates` on producers, and rewrites affected consumer params to `{"$$unknown": "after-apply"}` – including consumers that appear earlier in declaration order. Missing rotation handlers without `--credential` fail with exact `--credential` or `--replace` commands carrying the instance hash.

During apply, `obtain_token()` returns the existing marker when `Credentials.held()` is true or the producer is a credential source. Otherwise it calls `State.renew()`, invokes `issue()`, immediately writes the updated marker to state, and emits rotate lifecycle events. `obtain_credentials()` binds native token values into graph providers via `op: "bind"` when a graph resource consumes a native token.

A late drift read can trigger a rotation after an earlier consumer job has already finished. At the end of `run_jobs()`, if `state.stopped` is unset, `refresh_consumers()` scans current records for held versions, finds completed units whose `record.params` differ after `set_versions()`, and re-applies those units with `detect_drift: false` – even when the job that triggered the rotation failed.

## Provider boundary and error scrubbing

`for_write()` in `tokens.blood` clones the `Instance` before calling `Cloud.create()` or `Cloud.update()`, injecting plaintext values only into the copy sent to the provider:

| Resource type | Write behavior |
| :--- | :--- |
| `aws/lambda/LambdaFunction` | Injects loaded values only for `Environment.Variables` entries whose marker changed |
| `cloudflare/workers/WorkerScript` | Sends `null` for unchanged secret markers and loaded values for changed bindings |
| `cloudflare/secrets-store/SecretsStoreSecret` | Injects the loaded string into `Value` |
| `cloudflare/r2/R2Catalog` | Injects the loaded string when `Token` is non-null and changed, otherwise drops `Token` |

`scrub_fault()` sanitizes provider errors across `Refused`, `NotFound`, `Exists`, and `Unknown` faults before logging or returning them. For every secret value in the sent instance – skipping non-credential Lambda environment variables – it replaces both the raw string and its JSON-escaped form with `[redacted]`.
