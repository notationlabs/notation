# Secrets Engine

Notation stores opaque credential markers rather than plaintext values in local or remote state and workflow journals. Registered secret strings are stripped from error messages before any failure is recorded or emitted.

## Credential Markers

A `CredentialMarker` (`packages/resource/src/credential.ts`) stands in for a secret value inside persisted `params`, `output`, and step results:

```ts [packages/resource/src/credential.ts]
export type CredentialMarker = {
  $credential: { resource: string; name: string; version: string | null };
};
```

Each marker identifies the producing `resource`, the credential property `name`, and an opaque `version`. When a producer creates, rotates, or receives `--credential`, its marker gets a new `version` so consumer `params` diffs trigger updates.

When a takeover or read lacks a marker, `addCredentialMarkers` inserts a `null` version. This signals that Notation holds no value and must mint or load one before a consumer can use it.

`omitCredentials` strips a resource's own credential fields, and `getOperationState` replaces taken credential markers with `undefined` before `update`, `delete`, or `rotate`. `assertNoHiddenCredential` rejects any `hidden: true` param referencing a `CredentialRef` because hidden params are omitted from state and would trigger rotation on every deploy. `assertNoReplaceOnlyCredential` rejects a credential in a param that only a replace changes (`immutable`, `primaryKey`, `secondaryKey`, or any param of a resource without `update`), whether it comes from config or a contribution: each new version, including one minted for another consumer, would replace the resource. It checks the refs in config and in contributions of values, and the markers in the planned params, which catch a function contribution once the producer has a record. `planKnownParams` runs both checks, so plan and deploy's `notation:validate` fail before any change.

## Sensitive values

A value of a `sensitive` field that isn't a credential has a marker with its hash (`packages/resource/src/sensitive-value.ts`):

```ts [packages/resource/src/sensitive-value.ts]
export type SensitiveMarker = { $sensitive: string };
```

The hash is `scrypt`, salted with the resource ID, the field and the path. So two resources have different hashes for one value, and every process computes the same hash for the same value. This lets diffs compare markers.

`hideSensitive(resource, values)` puts the markers in, and keeps each value in the memory of the process. `revealSensitive(values)` puts the values back. The engine works with markers, and reveals them only for a call:

| Step | What happens |
| :--- | :--- |
| `readParams` and `readPlanParams` (`packages/reconciler/src/sensitive-outputs.ts`) | Compute the params from code, and hide them |
| `create` and `update` | `revealForCall` inside the journaled step. It throws if the value changed since the deploy computed its params |
| `read` | Gets revealed params. The step hides the result before it returns |
| `find` | `revealForLookup` makes the read of a missing value throw. A lookup by a hash would find nothing, and deploy would create the resource twice |
| Errors | `messageScrubber` removes the revealed values before a step records the error |

**A process that continues a deploy has no values at first.** So it computes the params from code again (`holdDeclaredValues`) before it makes a call.

**Outputs.** When code takes a sensitive output of another resource that state has only as a marker, `MissingSensitiveValue` is thrown. `withSensitiveOutputs` catches it, looks for the value in the code of that resource, then reads the resource from the provider, and runs the code again. If neither has the value, the error says to replace that resource.

**Records from before v0.46.0** hold the values. `DurableStateBackend` hides them as it reads them (`recordHider`), and marks the record as `unhidden`. A deploy that has nothing else to change then writes the record again. A record whose class can't be loaded stays as it is.

**The Blood engine** writes the same markers, so either engine can continue the other's deployment. It sends values to a TypeScript provider, and a marker where it has no value. `packages/core/src/orchestrator/serve-providers.ts` hides both sides before it compares them. `packages/resource/test/blood-agreement.property.test.ts` writes values and their markers to `blood/packages/notation/agreement.jsonl`, and a Blood test checks that Blood gives the same ones. See [the Blood internals](../../blood/docs/internals/secrets-engine.md#sensitive-values).

## In-Memory Credential Tracking

`packages/reconciler/src/credentials.ts` maintains two process-local structures that never leave memory:

| Structure | Role |
| :--- | :--- |
| `held` | Maps each credential `version` to its plaintext value |
| `unobtainable` | Stores deferred `UnobtainableCredentialError` instances per consumer and credential |

`held` is a `Map<string, unknown>` populated via `holdCredential(value, version = randomUUID())`, so each deploy process starts with an empty `held` map. `unobtainable` is a `WeakMap<BaseResource, Map<string, Error>>` keyed by `taker` and `${resource}.${name}` via `deferUnobtainable`.

When a resource operation runs, `revealCredentials(value, taker, recorded)` walks `value` with `mapChangedCredentials`.

If a marker matches `recorded` at the exact same object path, it substitutes `undefined` because the consumer already holds that version. Otherwise, it resolves the secret from `held`, or throws from `unobtainable`.

Because deferred errors throw only inside `revealCredentials`, a delivery that replays a consumer operation from the journal succeeds without failing on unheld non-rotatable secrets.

On `create`, `holdCreated(resource, result)` extracts each schema `credential` property, validates it under `"create"`, registers it in `held`, and returns `{ key, credentials, invalid }`.

## Credential Minting

`mintNeededCredentials` (`packages/reconciler/src/durable/credentials.ts`) runs on kept, non-`"creating"` producers before reconciliation reaches their consumers:

1. **Passed credentials** – For each matching `--credential` target, `applyPassedCredential` calls `holdPassedCredential`. It reads `process.env[target.variable]`, registers secret strings, validates under `"deploy"`, and checkpoints only `version` in `"passed"`; on replay without `held`, it reloads the variable under the saved `version` before `recordCredential` persists the marker.
2. **Consumer needs** – Step `"credentials:needed"` runs `getCredentialsToMint` across all consumers. It detects `"no-version"`, `"consumer-added"`, `"consumer-create-unfinished"`, and `"consumer-behind"` via `getChangedCredentials`.
3. **Eager rotation** – For unpassed needed credentials with `resource.rotate?.[name]`, `rotateStep` calls `rotate` in `"rotate"`, holds the returned value, and immediately persists the new marker with `recordCredential` because rotation revokes the prior secret. Non-rotatable credentials throw `UnobtainableCredentialError`.

## Credential Acquisition

A consumer's `decide` node lists in `received` the credentials that its operation receives: every marker in its params for a create or a replace, and the markers whose version changed for an update. The `obtain` node of each producer then runs `obtainCredentials` (`packages/reconciler/src/durable/credentials.ts`) on that producer's markers. A credential whose current version, in the producer's output, is held needs nothing. For any other credential:

- **Credential sources** – Calls `loadSourceCredential`, which invokes `source.loadCredential`, validates under `"load"`, calls `recordSecretStrings`, and stores the value in `held` under the source's deterministic `version`.
- **Non-rotatable credentials** – Calls `deferUnobtainable` with `reason: "not-held"` so the error surfaces only if `revealCredentials` runs.
- **Rotatable credentials** – Loops `attempt = 0, 1, ...` calling `rotateStep` until `holdsCredential(version)` is true, skipping journaled attempts without an in-memory value. Once held, it writes the new version to the producer's record. If an earlier consumer of the producer failed, it rotates nothing and the consumer is blocked.

The consumer's `apply` node sets each received credential to the version that the `obtain` node returned. The consumers that took the old value are updated by their `refresh` nodes. See [Durable Execution](./durable-execution.md#apply-graph) for the nodes and their order.

A placeholder's second phase decides again in its `full-decide` node, and can receive a credential that its first phase did not. Examples are a credential that only a contribution sets, or a value that the drift read of the first phase found the remote lost. The `obtain` node of each producer then acts on that decision as it does for any consumer, and the `full` node takes the versions it returned.

## Source Prefetching

Plan and deploy read sources one at a time, in dependency order. So without help, the first read of a source can come halfway through a deploy, after other resources have changed. A source class can define the optional `prefetch` operation to fetch what all of its sources need at the start instead. For example, `OnePasswordSecret` uses it so that the 1Password desktop app shows at most one approval prompt, right after the command starts. See [1Password Internals](./1password-internals.md#fetching-items).

`prefetchSources` (`packages/reconciler/src/prefetch.ts`) runs `prefetch` in three steps:

1. **Choose the sources.** It takes each source that has a `prefetch` and depends on no other resource (`getDependencyIds(source)` is empty). It plans the params with `planParams`, and resolves `~state` refs through `recordedOutputs`. It leaves out a source whose params are still unknown, and checks the others with `validateParams`. It groups the sources by their `prefetch` function. Every source of a class has the same function, so each group is one class.
2. **Call each group.** It calls each group's `prefetch` once, with `{ id, params }` for every source in the group, and with `executionId`, `app`, `stage` and `notify`.
3. **Collect the failures.** It scrubs the message of each source in `failed` with `scrubSecretValues`, and after the last group throws one `SourcePrefetchError` that lists them all.

Each source that is left out is fetched later by its own `read`. A source that depends on another resource is left out even when that resource's outputs are in state. Plan and deploy can replace the resource, and then its new outputs are unknown. Params built from the old outputs could name a value that no longer exists, and the source would fail a plan or deploy that would otherwise pass.

A `prefetch` that throws stops the calls of the groups after it, and the failures from the groups before it are dropped. `prefetchSources` scrubs the error with `scrubError` and rethrows it. A class throws in this way for a failure that concerns all of its sources, such as a missing `op` binary.

A `SourcePrefetchError` names each failed source, its type and its message:

```txt
2 sources could not be fetched.
  stripe-key (1password/secrets/OnePasswordSecret): <message>
  database-url (1password/secrets/OnePasswordSecret): <message>
```

`@notation/reconciler` exports `SourcePrefetchError` and the `FailedSource` type.

### When plan and deploy call it

| Command | Call site | Runs before |
| :--- | :--- | :--- |
| `plan` | `createPlan` (`packages/reconciler/src/planner.ts`), after `readRecordedOutputs` | The first `planResource` |
| `deploy` | `deploy()` (`packages/reconciler/src/durable/deploy.ts`), inside `withDeploymentHold`, with the recorded outputs of the `notation:recorded-outputs` step. In the `notation:prefetch` step right after it, until that step has once succeeded. After that, at the first `read` or `loadCredential` that runs in a delivery | The first node of the apply graph that reads or loads a source, until the `notation:prefetch` step has once succeeded |
| `destroy` | Not called | |

**The eager call in `deploy()` is in the `notation:prefetch` step, but the step journals only `null`.** The durable runtime runs `deploy()` from the top on every delivery of the workflow, and replays the steps that finished from the journal. The result of `prefetch` is only in memory, so a delivery uses nothing that an earlier delivery fetched. A delivery ends when the deploy suspends, so a deploy has more than one delivery when it wakes after a suspend, such as a retry delay.

- **The `notation:prefetch` step** calls `prefetchSources` right after the `notation:recorded-outputs` step. This is after `notation:validate` and after the deployment hold is acquired. So a validation or override error comes before any prompt that a `prefetch` shows, and a deploy that waits for the hold shows no prompt while it waits. Nothing has changed at that point. The step function runs in each delivery until it has once succeeded. So if the process stops during the step, for example at the 1Password prompt, the next delivery calls `prefetch` again before any change. If the step fails, the journal holds its `SourcePrefetchError`, and a delivery that replays the step fails with the same error.
- **A delivery that replays the `notation:prefetch` step** calls `prefetchSources` at most once, and only when a `read` or `loadCredential` of a source that `canPrefetch` accepts runs. `DeployContext.getPrefetched` is a function that starts the call the first time it is called, and returns the same promise after that. The promise keeps a rejection, because the deploy fails anyway. `sourceContext` calls it inside the `read` step, so a `read` that is replayed from the journal does not call it. `loadSourceCredential` calls it before `loadCredential`. A `read` or `loadCredential` of a source that `canPrefetch` rejects, such as a source of a class with no `prefetch`, does not call it. A delivery that replays every `read` and loads no value calls no `prefetch`. A delivery that does need values fetches all the sources in one call for each class, so it shows at most one prompt.

For a definite replacement, plan calls `loadCredential` for sources with known inputs that the new instance and its dependents need. Deploy calls `checkReplacementSources` before applying the graph. It checks even sources that depend on unchanged resources, deferring those that need outputs from new or replaced instances. A late delete-first replacement triggers another check for its blocking dependents.

Deploy keeps loaded values in memory by version. It never journals the result of `loadCredential`. A process that resumes after a retry delay may need to fetch the value again.

In a plan, and in the `notation:prefetch` step of a deploy, a source that fails in `prefetch` stops the command before it changes anything. Without `prefetch`, a source that no replacement check needs can fail later, after other resources have changed. In a delivery that replays the `notation:prefetch` step, a failed `prefetch` throws from the `read` or `loadCredential` that started it, so the `SourcePrefetchError` can come after resources have changed. It lists every source that failed, also sources that the delivery does not read or load. The error comes from the first `read` or `loadCredential` of any source that `canPrefetch` accepts, even when that source was fetched and a different source failed.

### Passing the result to `read` and `loadCredential`

`prefetchSources` returns a `PrefetchedValues` map from each `prefetch` function to the `prefetched` value that it returned. The engine does not look inside the value:

- The planner keeps the map for the plan. `deploy()` keeps a promise of it behind `DeployContext.getPrefetched` (`packages/reconciler/src/durable/types.ts`).
- `prefetchedFor(prefetched, source)` looks up the entry for the source's class, for a source that `canPrefetch` (`packages/reconciler/src/prefetch.ts`) accepts: its class has a `prefetch`, and it depends on no other resource. `prefetchSources` uses the same rule. The planner and `sourceContext` (`packages/reconciler/src/durable/source.ts`) spread it into the context of `read` and `loadCredential` as `context.prefetched`.
- `context.prefetched` is undefined when the class has no `prefetch`, when the source depends on another resource, or when no source of the class had known params.
- The engine never writes the value to the journal or to state. It drops it when the plan or deploy ends.

The value is kept apart from `held`. `held` is keyed by credential version, and a source's credential version is a hash of its `revision`, which `read` computes later. At prefetch time there is no key. The engine still puts a value in `held` only when a consumer needs it.

### Notices

`context.notify(message)` removes known secret values from the message and emits a `reconciler.source.notice` event (`SourceNoticeEvent` in `packages/reconciler/src/events.ts`) with `level: "info"`, the class's `resourceType` and the message. `prefetchSources` does not await the emit, and ignores an emit that fails. The emitters in use, the pretty and NDJSON emitters of the CLI and the logger subscriber, write the event before they return. Pretty output (`formatPrettyEvent` in `packages/reconciler/src/logger-subscriber.ts`) shows the event as:

```txt
… Waiting for 1Password. Approve the request in the 1Password app. (1password/secrets/OnePasswordSecret)
```

## Source Versioning

`readAndDecideSource` (`packages/reconciler/src/sources.ts`) runs `source.readSource` inside `step.run("read", ...)`. It scrubs errors with `scrubError`, removes known secret values from warnings before journaling, emits `reconciler.source.warning` for each `warn()` message, and passes the validated result to `decideSource`.

For every declared credential on the source, `decideSource` constructs a marker using `computeSourceCredentialVersion` (`packages/reconciler/src/credentials.ts`):

```ts [packages/reconciler/src/credentials.ts]
export function computeSourceCredentialVersion(
  source: BaseResource,
  name: string,
  params: Record<string, unknown>,
  revision: unknown,
): string {
  return createHash("sha256")
    .update(
      sortedJson.encode([
        source.id,
        name,
        toComparableParams(source.schema, params),
        revision,
      ]),
    )
    .digest("hex");
}
```

Because the version hashes only `source.id`, `name`, `toComparableParams`, and `revision`, identical source state yields the exact same `version` across deploys without rotating downstream consumers.

`decideSource` returns `"create"` when no non-`"creating"` record exists, `"update"` when `diffParams` or `isDeepStrictEqual` detects output or marker differences, and `"noop"` otherwise.

## Stateless Credential Resolution

`statelessRun(scope)` (`packages/reconciler/src/stateless.ts`) shares prepared sources and a credential cache between `credential(ref)` and `deploy(resources)`. The [managed store](./state-store.md#managed-store-lifecycle) uses both so the token verified before deployment is the one available during provisioning. `credential(ref)` requires a standalone stateless source unless the run has already prepared it with its dependencies.

`deployStateless` starts a fresh run for each stateless app deployment:

1. **Declaration-time guard** – `stateless()` (`packages/resource/src/stateless.ts`) walks every non-`sensitive` config field with `forEachOutputRef` and rejects any `CredentialRef`, so plaintext credentials only flow into `sensitive: true` fields.
2. **Source read** – `deployStateless` reads sources in dependency order, except when only writers use a source. In that case it waits until a writer requests the input. It calls `readSource` with `state = undefined` and stores `decideSource(resource, undefined, params, result).output` on `resource`. The output includes the revision and the `$credential` marker, never plaintext.
3. **On-demand loading** – When a stateless driver calls `context.credential(marker)`, `deployStateless` confirms `marker.$credential.resource` is in `resource.getDependencies()`, is a credential source, and has `getCredentialVersion(source, name) === version`. On a cache miss in `values`, it calls `source.loadCredential`, scrubs returned strings with `recordSecretStrings`, validates under `"load"`, and caches the value by `version` so multiple consumers trigger at most one load per deployment.

`sources.Env` (`packages/std/src/resources/sources/env.ts`) also accepts an explicit `version` param (non-empty, non-whitespace, mutually exclusive with `track`). When `version` is set, `read` returns `{ revision: params.version }` without reading `process.env[params.key]`, but checking a replacement or writing a changed binding still loads the value.

### Writable credentials

`StatelessSecret` (`packages/resource/src/stateless.ts`) registers a writer and its optional input separately from the source. `run.deploy` calls `write(context, loadInput)` before `prepare(source)`. After a change, it discards the cached credential and reads the new revision. `run.credential` reads the destination without invoking the writer or resolving its input.

The Cloudflare service declares `STATE_TOKEN` as `{ secret: token, initialValue: randomKey({ bytes: 32 }) }` for a writable secret. `WorkerScript` calls `token.defer()` so the reconciler skips the writer until the Worker exists and has no published version. `context.initialiseSecret` then runs the writer under its own resource ID and reads the saved value. Upgrades inherit the published secret, even if the local token is missing. The managed store requires the original token to authenticate before an upgrade.

`secrets.Dotenv` (`packages/std/src/stateless/secrets.ts`) claims the resolved path and key when the writer receives a producer, either in config or during the same collection. A credential reference in config orders the writer after its producer during deployment.

For `initialValue`, `writeDotenv` (`packages/std/src/stateless/dotenv-file.ts`) reuses a nonblank value without taking a lock or loading the input. Otherwise it creates a sibling `.notation-lock` directory and checks that Git ignores the untracked destination before loading the input. For `value`, it skips an unchanged write. If the process dies during a write, confirm no writer is running before removing the lock directory and its staged credentials.

The writer rejects links and checks that `parseEnv` reads back the intended value without changing other keys. Inside `context.change` it stages a mode `0600` file, rechecks the destination's identity and contents, then renames the staged file into place. It removes the lock in `finally`.

## Value Fingerprinting

Credential sources such as `sources.Env`, `sources.Dotenv`, and `InfisicalSecret` use `trackRevision` (`packages/std/src/track.ts`) to hash secret values into deterministic `revision` strings without storing plaintext. Every digest is salted with `JSON.stringify([scope.app, scope.stage, scope.id])` so identical secrets across apps, stages, or resource IDs yield distinct revisions:

- **`"scrypt"`** – Runs `crypto.scrypt(value, salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 })` and returns `scrypt:<hex>`. `maxmem` is 256 MiB because `N = 2^17` with `r = 8` requires 128 MiB, exceeding Node's 32 MiB default.
- **`"hmac"`** – Requires `process.env.NOTATION_TRACK_KEY` (`assertTrackKey`) and computes `HMAC-SHA256(key)` over `salt + "\0" + value`, returning `hmac:<hex>`.

`trackRevision` memoises pending and resolved promises in a process-level `Map` keyed by `SHA-256(JSON.stringify([track, key, salt, value]))`. Rejected entries are deleted, and neither plaintext values nor track keys sit in the cache key.

## Redacted Wrapper

`Redacted<T>` (`packages/core/src/secrets/redacted.ts`) wraps secret strings in a private `#value` field to prevent accidental serialisation or logging:

| Member | Behaviour |
| :--- | :--- |
| `unwrap()` | Returns the underlying `#value` at the final provider boundary |
| `[Symbol.toPrimitive]()` | Throws `RedactedValueError` |
| `toString()` | Throws `RedactedValueError` |
| `toJSON()` | Throws `RedactedValueError` |
| `[Symbol.for("nodejs.util.inspect.custom")]()` | Returns `REDACTED_PLACEHOLDER` |

Coercion methods throw `RedactedValueError` instead of returning a placeholder that could be sent to a provider API. `REDACTED_PLACEHOLDER` evaluates to `"Redacted(<hidden>)"` for safe `console.log` and `util.inspect` output.

## Secret Scrubbing

`packages/utils/src/secret-values.ts` maintains a singleton registry on `globalThis[Symbol.for("@notation/utils/secret-values")]` so separate bundles in the same process scrub the same secret set. `recordSecretValue(value)` ignores empty strings and registers three representations per secret because provider SDKs may echo any of them in HTTP error payloads:

| Form | Encoding |
| :--- | :--- |
| Raw | Exact `value` string |
| Base64 | `Buffer.from(value, "utf8").toString("base64")` |
| JSON-escaped | `JSON.stringify(value).slice(1, -1)` |

`scrubSecretValues(text)` lazily sorts registered patterns longest-first so shorter substrings cannot leave fragments of longer secrets behind, replacing matches with `SCRUBBED` (`"<hidden>"`).

`scrubError(error)` rewrites `message` and `stack` in place while preserving the error class. It walks `cause` and `errors` recursively with a `seen` `Set` to guard against reference cycles.
