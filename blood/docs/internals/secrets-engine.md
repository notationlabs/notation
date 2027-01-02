# Credentials in the engine

Notation Deploy keeps plaintext secrets out of state records, plan output, and error messages by exchanging versioned `$$credential` markers between the planner, source sessions, and provider calls. Reusable credential sources and one-time issued tokens share the same marker format implemented in `blood/packages/cli/tokens.blood` and `blood/packages/cli/credentials.blood`.

A source read gives the engine a revision and a marker. An update can inherit an unchanged binding. A replacement needs the secret itself, so the planner can ask for the value even if the revision matches state.

For a definite replacement, `make_plan()` checks the bindings of the replacement and its dependents that must be recreated. Under the deployment lock, `deploy_locked()` checks those sources before starting jobs. If a source needs an output from a new or replaced instance, the engine defers the load until the output is available. For a replacement discovered during apply, `delete_blockers()` checks the affected dependents before deleting them.

## Credential markers and source session

A credential marker carries `resource`, `name`, and `version` inside a `$$credential` object. `check_records()` rejects malformed markers stored in state before planning or applying. `validate_secrets()` restricts credential references to accepted binding fields: `WorkerScript.Secrets`, `R2Catalog.Token`, `SecretsStoreSecret.Value`, and `LambdaFunction.Environment.Variables`.

For one-time credentials, `Credentials.Session` in `credentials.blood` keeps an in-memory `Held` map keyed by JSON-encoded `[id, name]`, recording the active `version` and an optional native plaintext `value`. For built-in sources in Blood apps on the Blood engine, `Sources.Live` in `sources.blood` reads the environment, dotenv files, 1Password and Infisical. TypeScript declarations and custom source classes use the provider session.

| Request | Purpose |
| :--- | :--- |
| `prefetch` | Batches independent sources before planning or applying |
| `read` | Validates source params, reads revision metadata, and returns markers and warnings |
| `load` | Loads a value for a replacement check or a provider write |
| `pass` | Sends an explicit `--credential` target to a graph provider and returns its marker |
| `bind` | Passes a native token value to a graph provider before writing a consumer |
| `reveal` | Reads a held graph-provider credential value when a native resource binds it |

The CLI creates a fresh execution ID for each session. In `source_change.blood`, the engine registers loaders by resource ID, checks the marker name and version, and caches a value only after the first successful load. If several resources need the same source at the same time, one load runs and all of them get its result. Loads of different sources run at the same time. The TypeScript provider session keeps its own loaders for source classes.

`apply_source()` checks the lock before calling `read_source()`, writes the record with `category: "credential-source"`, and skips the write on `Noop` when `group`, `provider`, and `depends_on` are unchanged.

`prefetch_sources()` skips sources with non-empty `depends_on` or unresolved params in native mode. The provider process receives the IDs of its sources and the recorded outputs for prefetch.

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

During apply, `obtain_token()` returns the existing marker when `Credentials.held()` is true or the producer is a credential source. Otherwise it calls `State.confirm()`, invokes `issue()`, immediately writes the updated marker to state, and emits rotate lifecycle events. `obtain_credentials()` binds native token values into graph providers via `op: "bind"` when a graph resource consumes a native token.

A late drift read can trigger a rotation after an earlier consumer job has already finished. At the end of `run_jobs()`, if `state.stopped` is unset, `refresh_consumers()` scans current records for held versions, refreshes consumers with older versions and follows their readers in dependency order. This runs even when the job that triggered the rotation failed. A failed repair blocks dependent readers. Independent repairs continue. A repair can restore a deleted dependent using a held value, but cannot rotate another token.

## Sensitive values

A field that a `Kind` lists in `sensitive`, such as the environment variables of a Lambda function, can have a value that isn't a credential. The engine puts a salted hash in its place: `{"$$sensitive": "scrypt:<hash>"}`. `SensitiveValues` in `blood/packages/notation/sensitive.blood` computes it, and has to give the same hash as `packages/resource/src/sensitive-value.ts`. The salt is the resource ID, the field and the path in the field. Two markers are equal if their values are, so a changed value is still found.

Keys stay visible, because deploy can't find a resource without its key. A param that takes a sensitive output of another resource is hidden too. `protected_params()` finds these in a Blood app, and a TypeScript app names them in `protected` of its manifest.

**The engine only works with markers.** `Cloud.Hashing` in `blood/packages/cli/sensitive.blood` keeps the values in memory for one command. These layers put them back where something outside the engine needs them:

| Layer | What it does |
| :--- | :--- |
| `Cloud.Hiding` | Sends values to a provider, hides what it returns, and removes the values from its errors |
| `State.Hiding` | Hides records as it reads and writes them |
| `Credentials.Hiding` | Sends values to a credential source, and hides what it returns |
| `FrontEnd.Hiding` | Gives values to code of the app, such as a `.map()` callback |

- **A create or update never sends a hash.** `instance_for_call()` fails if the command doesn't have the value.
- **A lookup by a hash would find nothing**, and deploy would create the resource twice. `check_lookup()` stops it.
- **Code can need a sensitive output that state has only as a hash.** `recover_output()` looks for the value in the code of that resource, then reads the resource from the provider. If neither has the value, the error says to replace that resource.
- **Records from v0.45.0 have the values.** Deploy writes them again with hashes, even if nothing else changed. A record whose class can't be loaded stays as it is.

## The type of a credential value

`notation.Secret` in `blood/packages/notation/secret.blood` wraps the text of a credential. The type has no text form and no JSON form, and its field is private to the SDK. The compiler therefore refuses to put a secret in a message, a log line, a state record or the arguments of a program. A struct that contains a secret can't be printed or encoded either.

`Secret.expose()` returns the text. The CLI and the SDK call it only where the value has to leave the process or go into a digest:

| Destination | Where |
| :--- | :--- |
| Params in the request to a provider | `plain_credential()` in `credentials.blood` |
| Binding of a Worker | `secret()` in `worker_publication.blood` |
| Input of the TypeScript process | `Bind` in `tokens.blood` and `read_stateless()` in `stateless_driver.blood` |
| Input of `op`, `curl` or `docker` | `one_password.blood`, `infisical.blood` and `container_image.blood` |
| Environment of `curl` | `add_bearer()` in `curl.blood` |
| Private file that replaces a dotenv file | `write_dotenv()` in `dotenv_file.blood` |
| Digests | `track.blood` |

`blood/test/secrets.test.ts` counts the calls in each file, so a new one fails the test until someone has reviewed it. The same test checks that the compiler refuses each way to print or encode a secret.

The type covers values that Blood loads, generates or receives, the token of the state store and the Infisical login. It doesn't cover these values:

- The credentials of AWS and Cloudflare stay in the environment, and `curl` reads them from there.
- After `for_write()`, the copy of the params has plain text, because the provider sends it as JSON.
- The answers of `op`, Infisical and the providers are plain JSON until the code has taken the value out.

## Provider boundary and error scrubbing

`for_write()` in `credentials.blood` clones the `Instance` before calling `Cloud.create()` or `Cloud.update()`, injecting plaintext values only into the copy sent to the provider:

| Resource type | Write behavior |
| :--- | :--- |
| `aws/lambda/LambdaFunction` | Injects loaded values only for `Environment.Variables` entries whose marker changed |
| `cloudflare/workers/WorkerScript` | Sends `null` for unchanged secret markers and loaded values for changed bindings |
| `cloudflare/secrets-store/SecretsStoreSecret` | Injects the loaded string into `Value` |
| `cloudflare/r2/R2Catalog` | Injects the loaded string when `Token` is non-null and changed, otherwise drops `Token` |

A provider can repeat a value that was sent to it on purpose, also in a later call. `Credentials.Session` therefore remembers every value that the run loads, writes, issues or reveals, until the deployment ends. Each watch pass starts with an empty list. `Credentials.scrub()` replaces the raw string, its JSON-escaped form, and its Base64 form with `[redacted]`. `Progress.Redacted` applies it to every event and line, and `run_with_credentials()` applies it to the final error.

`inherit_environment()` gets the unchanged secrets of a Lambda function from AWS, inside one update. The session never sees them, so `hide_inherited()` in `cloud.blood` removes them from the error of that update.
