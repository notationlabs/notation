# @notation/resource

## 0.46.0

### Minor Changes

- 7e45222: Export `mapToStandardError`, `mapToStandardCreateError` and `mapToCreatedError`, which map the errors of a provider's Blueprints client.

  Export `findEntry`, `waiting`, `checkState` and `keepContext`, which find a resource in a list and wait until a provider has finished.

### Patch Changes

- @notation/utils@0.46.0

## 0.45.0

### Minor Changes

- 72634d9: A resource's `create` can ask a person for a value, such as a token that only the provider's web page can make. Write `create` as an async generator and call `yield* ask({ page, instructions })`. `deploy` shows the instructions and reads the value without showing or saving it. Without a terminal, the resource fails and prints the instructions. The Blood engine fails the resource too, and names the TypeScript engine, which can ask.

### Patch Changes

- @notation/utils@0.45.0

## 0.44.0

### Patch Changes

- @notation/utils@0.44.0

## 0.43.1

### Patch Changes

- @notation/utils@0.43.1

## 0.43.0

### Minor Changes

- 73444a8: Resource authors can set `untested: true` until they can run a live test. Plan and deploy refuse to replace an untested resource, even with `--override-loss-protection`. You can still update it in place or destroy it.

  Resource authors can use `requireCreateResult: true` with user-chosen keys. After an interrupted create, deploy and destroy refuse to take ownership based on the name alone.

### Patch Changes

- 6d5a0a9: Fix deploys that dropped a config key called `__proto__` without an error, such as a tag with that name. The provider now receives the key, and plan shows a change to it.

  A contribution to a map can now also set a key such as `constructor`, which failed before with a conflict. A tag or a map entry with such a name is now removed from a Lambda function, a log group or an API Gateway resource when config no longer sets it.

- Updated dependencies [6d5a0a9]
  - @notation/utils@0.43.0

## 0.42.0

### Patch Changes

- @notation/utils@0.42.0

## 0.41.0

### Minor Changes

- a4fa6f9: **A deploy that deletes data now needs your approval.** This can stop a CI job that worked before. `deploy` lists what would be lost, such as the messages in a queue, and asks. If it can't ask, it changes nothing, exits with code 3 and prints a command with `--approve <code>`. The code approves only that list, for that app and stage. `notation destroy` works in the same way, and asks before it deletes anything.

  Pass `--yes` to go on without a question, for example in a job that removes preview stages. `watch` never deletes data.

  `deployApp` and `destroyApp` have an `approval` option. Without it, they refuse to delete data. Pass the `approval` from `reviewApp`, or `"all"`.

  Each resource class has to set `deletes` to the name of the data that a delete loses, such as `"messages"`, or to `false`:

  ```ts
  const queue = resource<QueueSchema>({
    type: "aws/sqs/Queue",
    provider: "@notation/aws/resources",
    deletes: "messages",
  });
  ```

- 72038fd: Stateful deployments check the lock before provider changes, including AWS retries through the Smithy Node transport, Docker builds, logins and pushes, and guarded 1Password creates. If another deployment takes the lock, requests already sent can still succeed. Check the affected resources before retrying. Stateless deploys take no lock.

  For custom providers, the reconciler checks global `fetch` requests except GET and HEAD and rejects automatic redirects on writes. With other clients, call `beforeChange` from `@notation/resource` and await it before each write attempt. For internal retries, pass the signal from `changeSignal` after the check.

  Hosts can install callbacks with `setBeforeChange` or scope checks to an operation with `guardChanges` from `@notation/reconciler`. Custom `DeploymentHoldLease` implementations must provide `renew` and `changeSignal`. Stopping a lease invalidates it locally.

- a4fa6f9: Plans, events and error messages don't contain the values of sensitive params any more. JSON has `{ "$hidden": true }` in their place. A field can also hide only a part of its value with `sensitive: { path: ["Variables", "*"] }`.

  `PlanNode.params` is absent if Notation can't load the class of a resource, because it can't tell which values are secret.

- a4fa6f9: For a short time after an update, `plan` and `deploy` ignore a field that the provider still returns with its old value. They used to report it as drift. SQS, for example, can return the old value for up to a minute.
- a4fa6f9: Every resource ID now starts with its provider and product. `sqs-queue:orders` is `aws:sqs-queue:orders`, and a KV namespace with the ID `orders` is `cloudflare:kv-namespace:orders`. Resources of different providers or types can now have the same name in your code.

  The first deploy or destroy renames the IDs in the state. It doesn't change or replace any resource. After that, an earlier version of the CLI refuses to work with the app. Its error message says to destroy the stack. Don't do that. Upgrade the CLI instead.

  Use the new IDs in `--replace`, `--credential` and `--override-loss-protection`, and in scripts that read JSON output.

  If you share state, update the CLI on every machine and CI job before the first deploy with this version.

  If you run your own dispatcher with the embedded runtime, a worker on this version can continue an execution that version 0.40 started. See the note about that.

- a4fa6f9: `plan`, `deploy`, `destroy` and `watch` have new output. A plan shows each changed field with its old and new value, says what happens to the old copy of a replaced resource, and lists changes that lose data last. A deploy shows one row for each change, says what it waits for, and ends with the result and the public URLs. An error appears once, with the call that failed and the place in your code.

  `notation status` lists what is deployed, from the saved state.

  `notation plan` works before the state store exists.

  `deployApp` and `destroyApp` return the result of the run. The JSON events have a time, and `reconciler.resource.finished` and `reconciler.run.finished` say what happened to each resource and to the whole run. Plan nodes have `changes` and `group`, and a resource class can set `publicUrls`.

### Patch Changes

- 72038fd: A failed delete keeps the resource in state. TypeScript providers can throw `ResourceDeletionRefusedError` when the provider definitely rejected a delete. If a read confirms the instance is still there, Notation clears the mark for that attempt.

  After an interrupted delete, plan treats provider-assigned IDs and computed outputs as uncertain. Deploy checks readable resources marked `pendingDelete` before reusing outputs, including through `~state`, even with drift detection off.

  If a replacement loses its reply and lookup returns the original key, Notation keeps both sets of dependencies so destroy can still remove resources in order. Switching engines preserves extra fields on resource records.

- 805b6ea: `--replace` now deletes a `KVValue` or `KVJsonValue` before recreating it at the same key. Expect a gap while the key is absent. Changing the key still creates the new value first. For classes with `replaceCreatesFirst` and no generated physical name, deploy deletes first when only `--replace` requires replacement, even if a mutable field changed.
- Updated dependencies [72038fd]
  - @notation/utils@0.41.0

## 0.40.0

### Minor Changes

- 74d0ea4: Declare apps in Blood and run either Blood or TypeScript declarations with either deployment engine. Keep existing resource IDs, SQLite records and shared state when switching. Blood users install the native CLI and simulator with `blood/install.sh`, and apps fetch the package `notation` from Git.

  Lambda updates preserve unchanged credentials and keep secret values out of state. EventBridge `once` schedules require a whole UTC minute between 1970 and 2199.

### Patch Changes

- e037054: Upgrade to `@notation/blueprints-cloudflare` 0.14 and `@notation/blueprints-core` 0.2.2. The client recognises more errors of DNS records and Workers routes.
  - @notation/utils@0.40.0

## 0.39.1

### Patch Changes

- @notation/utils@0.39.1

## 0.39.0

### Patch Changes

- @notation/utils@0.39.0

## 0.38.0

### Patch Changes

- @notation/utils@0.38.0

## 0.37.0

### Minor Changes

- ba443db: Cloudflare `stateStore()` users can keep their existing configuration. Notation now saves a generated token after creating the Worker and before publishing its first version. Retry an interrupted setup with the same command.

  Custom `ManagedStateStore` implementations must replace `check` and `provision` with `declare({ app, expect })`. Return the URL output reference and a read-only `read()` method. Check the expected version and route status before writing, or require an unpublished endpoint when `expect` is `null`.

### Patch Changes

- @notation/utils@0.37.0

## 0.36.0

### Minor Changes

- 97b31eb: Set `state: false` in `notation.config.ts` to run `notation deploy` without a state store. Import resources from `@notation/std/stateless` and `@notation/cloudflare/stateless` to deploy files, Workers and KV directly against live provider state. Embedded callers can use `deployStatelessApp`.

  Run only one deployment at a time against the same resources. Stateless deployments take no lock and leave resources in place when you remove them from code.

- 97b31eb: Pass `secrets.Dotenv`, `secrets.ApiCredential` or `secrets.Secret` from the respective `/stateless` exports of `@notation/std`, `@notation/1password` or `@notation/infisical` to `stateStore` as `token`. The Cloudflare service contributes a generator through `StatelessSecret.contribute({ initialValue })`. Notation generates and saves a token only when both the store and the credential are missing. Pass a source's `.credentials.value` instead for read-only access.

  In a stateless app, use `initialValue` to initialise a missing credential from a generator or another credential. `secrets.Dotenv` also accepts `value` to follow changes to a source on each deploy. Stateless deployments now fetch fields from the same 1Password item together.

### Patch Changes

- @notation/utils@0.36.0

## 0.35.0

### Patch Changes

- db559b5: Plan and deploy compare Dates by their instant. Before, two Dates with the same instant on an immutable param, or on an immutable output after an update, counted as changed, and a change from a Date to an object was missed. Maps, Sets and Errors are now compared by their members and messages: before, any two Maps, any two Sets or any two Errors counted as equal. The diff that plan shows has a Date as its ISO timestamp, a Map as its `[key, value]` pairs, a Set as a list and an Error as its message, not as `{}`.

  `Api.CreatedDate` and `LambdaIamRole.CreateDate` are now immutable, following the blueprints that prove that no update changes them. `~state` can read them.
  - @notation/utils@0.35.0

## 0.34.0

### Patch Changes

- @notation/utils@0.34.0

## 0.33.0

### Minor Changes

- 40af5eb: Deploy now creates, updates and replaces resources as a graph. Resources that don't depend on each other change at the same time, up to a limit of 10 by default, which `--concurrency` on `notation deploy` and `notation destroy` sets. A resource that fails no longer stops the deploy: only the resources that need it are left as they are, and deploy then reports every failed and skipped resource together. Events from different resources can interleave.

  **If you write your own resource types:** deploy and destroy used to run one operation at a time, and no longer do. Only a dependency puts two resources in order. If several of your resources change one object at the provider by reading it and writing it back, such as entries in one list, they can now overwrite each other without an error. Make those operations wait for each other, as "Operations that run at once" in the docs on resources shows, or until then deploy with `--concurrency 1`.

  A dependency cycle is applied once: the placeholder is created or replaced without the contributions of the other members, the other members are applied, and the placeholder is then updated with the contributions. Deploy and plan now refuse, before any change, the cycles that this can't apply: members whose types block each other's delete, a placeholder whose type blocks the delete of a member it takes a contribution from, and a member that reads an output of the placeholder that an update can change. Before, such a cycle could fail partway through a deploy.

  When a resource needs a credential that deploy must rotate, the resources that take the same credential still run one at a time, and those that took the old value are updated right after the rotation, now alongside the resources that follow. Resources that take credentials of two producers that share a resource also run one at a time. When one resource needs new values of several credentials, deploy rotates them all before it updates the resources that took the old values, and updates each of those once, with every new value it takes, before it rotates another credential. If a resource that takes a credential fails, deploy no longer rotates that credential for a later resource, since the rotation would revoke the value that the failed resource still uses: the later resource is left as it is and reported. A deploy that was redelivered after a resource received a credential, and before deploy recorded it, now updates that resource in the same deploy rather than the next.

  A resource that moves away, in code, from a resource that the same deploy replaces delete-first is still updated before the delete, as before, and so is a resource that blocks the delete only through other resources that block it. In rare states this order conflicts with the order of the code, and deploy then deletes and creates again the fewest of these resources that resolve the conflict. If it cannot find them after trying 1,000 orders, it fails the replace with an error that says so, and deploys the rest. The placeholder of a cycle that moves away from such a resource gets its update with the contributions before the delete, so the cloud no longer refuses the delete because the placeholder still uses the resource. When the replaced resource joins the placeholder's cycle in the same version of the code, the delete cannot wait for that update. If the placeholder is not replaced too, deploy then fails the replace before it deletes anything, with an error that names the resources and says how to get out of the state, and plan refuses it. A delete-first replace that has to delete records which block each other's deletes in a loop now fails with an error that names them, and plan refuses it before any change. This can happen when a retired instance that an earlier deploy did not delete uses a record that uses its replacement. Before, such a deploy failed partway through. Deploy fails only that resource and the resources that need it, and only if it decides that replace, so the deploy after a failed deploy is not held up by a replace that it does not make. A resource that takes a new dependency waits for a resource that still uses it, directly or through other resources, and blocks its delete, when the new dependency leads back to that resource, so that a failure of that resource does not leave the two in a loop that no later deploy can delete.

  The step keys of deploy have changed, so don't resume a deploy that was interrupted before the upgrade. Start a new one.

- 40af5eb: A computed output in a resource schema can now be marked `immutable: true`, which declares that only a replace changes it. `resource["~state"].outputRef(key)` can read such an output, and also a computed `primaryKey`, which counts as immutable without the flag. Before, `~state` could read only params.

  The types cannot check this claim, so deploy checks it after each update. When an update changes an immutable computed output or a computed `primaryKey`, deploy records the new value and then fails with an error that names the output.

  These AWS outputs are now immutable: `LambdaFunction.FunctionArn`, `Queue.QueueArn`, `LambdaIamRole.Arn` and `RoleId`, `EventBus.Arn`, `DefaultEventBus.Arn`, `EventBridgeRule.Arn`, `LambdaEventSourceMapping.EventSourceMappingArn` and `Api.ExecuteApiSourceArn`.

### Patch Changes

- 40af5eb: Plan and deploy now fail when a credential is placed in a param that only a replace changes: one that is `immutable`, `primaryKey` or `secondaryKey`, or any param of a resource without `update`. This covers config and contributions. Before, each new version of the credential replaced the resource that took it, also one that held data, and a rotation for any other consumer of the credential made a new version. With `rejectReplace` on the param, the replace failed after the rotation had revoked the resource's value. An existing config of this kind now fails at plan with an error such as `worker cannot take the credential Value of token in name: name is a param that only a replace changes, and each new value of the credential would replace worker. Take the credential in a param that an update can change.` Move the credential to a param that an update can change.
- 40af5eb: Fixed a `~state` ref failing when its target has an output named `$unread`. Deploy took that output for a failed read.

  In `@notation/resource`, an entry of `RecordedOutputs`, which `getParams` and `planParams` take as `recordedOutputs`, is now `{ outputs }` for a target with outputs, in place of the outputs themselves.

- 40af5eb: Fixed deploy and destroy losing track of a resource after a create or update that did not finish cleanly.

  - If the outcome of an update is not known, state now records the dependencies and fields that it may have changed. A later deploy or destroy does not delete a dependency that the resource may still use, and the next deploy sends those fields again, even if the code has gone back to the old values.
  - If the code changes before an unfinished create is recovered, deploy now looks for the resource under the params that the create sent.
  - If a create or update succeeds and the read after it fails, state now records the change. The next deploy finishes the read without repeating the change. Until then, resources that read its outputs are not deployed with old or missing values.
  - @notation/utils@0.33.0

## 0.32.1

### Patch Changes

- @notation/utils@0.32.1

## 0.32.0

### Patch Changes

- Updated dependencies [99c1dac]
  - @notation/utils@0.32.0

## 0.31.0

### Patch Changes

- @notation/utils@0.31.0

## 0.30.0

### Minor Changes

- 047890f: The role of a `lambda()` or `$lambda` no longer grants `logs:CreateLogGroup`. When the role granted it, through the managed policy `AWSLambdaBasicExecutionRole`, the function's log group was sometimes created again a few seconds after destroy deleted it. The managed policy is no longer attached. The role's inline policy, `<id>-role-policy`, grants `logs:CreateLogStream` and `logs:PutLogEvents` on the function's log group. `LambdaGroup` has a `logGroup` property, and its `policy` is always deployed.

  Deploy creates a function's log group and the inline policy before the function, and destroy deletes the function before them, so the function can't run before the role is allowed to write to the log group. Deploy generates the name of a new log group, such as `/aws/lambda/<app>--<stage>--<id>-log-group-1a2b3c4d`, and sets the function's `LoggingConfig.LogGroup` to it. A log group that a deployment already has keeps its name and its logs.

  A `physicalName` rule takes a `prefix`, which starts each name that deploy generates.

- 91cae50: A `"param"` schema item can declare `default`: the value that the remote holds when the param is unset. Plan and drift detection fill it into the desired params and the state params wherever they leave the param unset, and never into a read. With `default: null`, a param left unset in config is compared with a read that returns `null`, so drift notices a field that was set outside Notation, and plans an update whose `patch` holds `null`. The params that operations receive are not filled.

  Diffing compares a `null` param, and still skips an `undefined` one. `null` means that the field is known to be unset, and `undefined`, or a missing key, means that the param is not managed, or that the read did not return it. A read should return `null` for a field that the remote has unset.

- 91cae50: Add `standardError`, `standardCreateError` and `createdError`. Each returns the error to throw for an error of a provider call, and a provider package ends the `catch` of the call with `throw`, such as `throw standardError(error)`. Deploy chooses its next step from the type of the thrown error:

  - `standardError(error)` returns `ResourceOperationPendingError` for an error that the blueprint gives the kind `retry`, so deploy tries the operation again after 10 seconds. It returns every other error unchanged.
  - `standardCreateError(error, { outcomeUnknown })`, for the call that creates a resource, returns `ResourceCreationUnknownError` when the create may have made the resource, so deploy looks for it. When the blueprint's entry for the error has a `callMayHaveApplied` value, that value is used. Otherwise the create may have made the resource when `outcomeUnknown` is true and the blueprint doesn't list the error, or gives it the kind `retry` or `unknown`. The provider package sets `outcomeUnknown` from the error alone, and sets it to true after a network failure or a server error, for example. `standardCreateError` returns `ResourceAlreadyExistsError` for an `already exists` error, so deploy takes the existing resource over, and otherwise returns what `standardError` returns.
  - `createdError(error)` returns `ResourceCreationUnknownError` with the error's message for an error of a call that a create makes after the resource exists, such as a call that configures the resource after the call that creates it. Deploy then reads the resource and updates it to match the config.

  `standardError` and `standardCreateError` read the blueprint error with `matchError(error)` from `@notation/blueprints-core`, or take it as `known`, such as `throw standardError(error, { known: matchError(error, client.deleteBucket) })`.

### Patch Changes

- @notation/utils@0.30.0

## 0.29.0

### Minor Changes

- d657c95: `credentialSourceResource()` takes an optional operation, `prefetch(sources, context)`. Plan and deploy call it once for each class of source, with every source of the class that depends on no other resource and whose params are known, before they plan or change any resource. The other sources are fetched by their own `read`. Deploy calls it inside the deployment hold, in each delivery of the deploy workflow until one call has succeeded. A later delivery of the deploy workflow, such as a resume or a wake after a retry delay, calls it once at the first `read` or `loadCredential` that runs, and does not call it when it replays every `read` and loads no value. `destroy` does not call it.

  - `prefetch` returns `{ prefetched, failed }`. The engine keeps `prefetched` in memory until the plan or deploy ends, and passes it as `context.prefetched` to the `read` and `loadCredential` of each source of the class that depends on no other resource. It never writes it to the journal or to state.
  - When `failed` is not empty, plan and deploy throw one `SourcePrefetchError`, which lists every failed source with its scrubbed message. In a plan, or in the call at the start of a deploy, nothing has changed at this point. In a later delivery, resources can have changed before it.
  - `context.notify(message)` emits a `reconciler.source.notice` event, which pretty output shows as `… <message> (<type>)`.

### Patch Changes

- @notation/utils@0.29.0

## 0.28.1

### Patch Changes

- @notation/utils@0.28.1

## 0.28.0

### Patch Changes

- @notation/utils@0.28.0

## 0.27.1

### Patch Changes

- @notation/utils@0.27.1

## 0.27.0

### Patch Changes

- @notation/utils@0.27.0

## 0.26.0

### Minor Changes

- 5436b53: Output refs are typed as refs (RFC 0027). `resource.outputRef(key)` returns an `OutputRef<T>`, `resource.credentials.<name>` a `CredentialRef<T>`, and `resource["~state"].outputRef(key)` a `StateRef<T>`. A ref used as a string, such as `new URL(queue.url)`, now fails the type check. `outputRef` no longer removes `undefined` from an optional output.

  - `@notation/resource` exports the types `Input<T>`, `DeepInput<T>`, `Resolved<T>`, `ResolvedValues<T>` and `Derived<T>`, and `text`, `all` and `map` to compute with refs: `` text`${queue.arn}-*` ``, `api.url.map((url) => new URL(url).host)`. `isDerived` checks whether a value is a derived value. Plan shows a derived value once its refs are known, and only its own path is unknown before then. A resource's `config` and `contribute` take `DeepInput` of the params. `text` and `all` are marked `@resource`, so a function bundle that calls them fails to build.
  - Each ref has a `kind`: `"output"`, `"credential"` or `"state"`. `StateOutputRef` is removed: a `~state` ref has the kind `"state"`. `isCredentialRef` and `isStateRef` check the kind. `outputRef(key)` throws for a credential key: use `credentials.<key>`.
  - `deriveParams` receives config, and the config of its dependencies, with their refs filled in. At plan, reading an unknown ref in config throws `PendingOutput`. So does reading a credential that plan expects deploy to rotate. Reading a value in config that is a ref to the resource's own physical name, or a credential, throws, at plan and at deploy. A `deriveParams` that annotates `deps` types it as `ResolvedDependencies<Deps>`. A helper that `deriveParams` calls with `deps.x`, and that types its argument as a resource instance type such as `WorkerScriptInstance`, must type it as `ResolvedDependency<WorkerScriptInstance>` instead, because the type of `deps.x` leaves out the instance's private members. `@notation/resource` exports `ResolvedDependency`. Each entry of `deps` is now a view of the dependency, an object whose prototype is the dependency, at plan and at deploy, so `deps.x === x` is false. Before, deploy passed the instance. The `config` of each view is a copy, so a change to `deps.x.config` doesn't change `x.config`.
  - `contribute` takes a `~state` ref only where the value can be `undefined`, because the ref resolves to `undefined` when state has no record. A contribution can leave out a field of an object, but not an item of an array: `DeepPartial` keeps the items of an array required, and so does the type of the items that `collect` receives. A `collect` rule can declare items narrower than that, and `contribute` takes the declared type. A read result (`Result<S>`) is typed with `DeepPartial` too, so the items of an array in a read result are now required too. A Worker script's `Bindings` and `DurableObjectTransferSources` take whole items, where they took any value, and a Lambda role policy's `PolicyDocument` takes whole statements.
  - `contribute(fn, { deps })` is deprecated, on a resource and on `kvJson()`. Contribute values with `text`, `map` or `all` instead. At deploy, the function receives the config of its deps with their refs filled in, as at plan. Its `deps` is typed as `ResolvedDependencies<Deps>`.
  - A `map` function that returns a promise, a function, or an object that is not a plain object or an array, such as a `URL` or a `Date`, fails, at any depth.
  - `OutputRefStringError` names `text` and `map` as the fix.
  - `@notation/aws`: `queue.arn`, `queue.url`, `bus.arn` and `bus.name` are `OutputRef<string>`. A dead-letter queue's `queue` and a `PolicyStatement`'s `Resource` take `Input<string>`. A `$lambda`'s `env` is `EnvVars`, a `Record<string, Input<string> | CredentialRef<string>>`. `lambda.env()` and `LambdaEnv` give plain values, and a credential as a `string`. `lambda.env()` throws outside the function, where it returned the declared values, which can be refs. A test that imports a function's module and calls `env()` must resolve imports with the `notation-runtime` export condition. The role policy's params hold `ResolvedPolicyStatement`. `@notation/aws/lambda` exports the types `OutputRef`, `CredentialRef`, `Derived`, `Resolved` and `ResolvedValues`, which the type of a declaration names.
  - `@notation/cloudflare`: a Worker's binding takes `Input<string> | CredentialRef<string>`. An output ref or a derived value that isn't a credential binds as plain text, where it failed before. A Worker that binds a `~state` ref fails. A Worker can bind an R2 bucket whose `Jurisdiction` is a ref or a derived value, and plan shows that binding as unknown until the jurisdiction is known. `environmentVariables` of a container take `Record<string, Input<string>>`, and `kvJson()`'s `value` and `contribute` take `DeepInput`. When the `Condition`, `ExpiresOn` or `NotBefore` of an `AccountToken` holds an unknown ref, plan marks every param that config doesn't set as unknown. Before, only the path of the ref was unknown. `@notation/cloudflare/workers` exports the same types as `@notation/aws/lambda`, for the type of a Worker declaration.
  - `@notation/build`: `Bundle` types its config as plain values. The analysis of a module counts a tagged template, such as `` text`…` ``, as a call of its tag.

- c8f08a2: Infra code reads a Worker's URL while infra runs (RFC 0026). `$worker` and `worker()` return a value with `url`, an `OutputRef<string>` of the Worker's workers.dev URL, which config, a contribution or a binding takes, and `text`, `map` and `all` compute with: `` text`${api.url}/github/webhook` ``.

  - `@notation/resource` exports `deferredOutputRef({ resourceId, key, resolve })`, which makes a ref to an output of a resource that is created once the infra modules have loaded. The key and the ref's type come from the type of the resource that `resolve` returns. `OutputRef.resource` is a getter. For a deferred ref, its first read calls `resolve`, and a read while the modules load throws. Each ref has `resourceId`, which `OutputRefStringError` and the canonical form of a ref read, so neither finds the resource.
  - `@notation/cloudflare`: `url` is the same ref on each read, and is not enumerable, so a copy made with spread syntax has none. A resource that holds it depends on the Worker's `WorkerSubdomain`. For `url: false`, the type has no `url`, and a read throws. `url` is typed from the `url` option, and a `boolean` that isn't a literal gives `url`.
  - A Worker's plain text binding to an output ref or a derived value is a contribution to its script, as a service binding is. So a Worker can bind its own URL with `addBindings(api, { OWN_URL: api.url })`, and two Workers can bind each other's. On the first deploy, such a Worker is uploaded twice. Before, such a binding was in the script's config. An existing Worker that binds an output ref or a derived value is updated once on its first deploy after this release: those bindings are now contributions, so they come after the fixed bindings, in canonical order.
  - A container's `environmentVariables` can be a function, which is called once every infra module has loaded, so it can name the Worker that hosts the namespace. Annotate its return type, `Record<string, Input<string>>`, when it names a Worker that binds the namespace.
  - `@notation/build` parses an `outputs:` clause in the `@declaration` mark. A runtime build fails a module that reads a listed output of a declaration, such as `api.url` in Worker code, and names the file and line. The runtime `$worker` throws for a read that the build can't follow.

### Patch Changes

- @notation/utils@0.26.0

## 0.25.0

### Minor Changes

- cf72708: `$worker` takes `entrypoint`, the class that the module exports as its default. A Worker that binds it gets `Service<Class>` in `env` when the class is a `WorkerEntrypoint`, so its RPC calls are typed, and a `Fetcher` otherwise. `Worker` has a second type parameter for the class. The build fails when `entrypoint` is not the class that the module declares and exports as its default, or when the module declares the class after `$worker`.

  - `worker()` takes `entrypoint` as a marker from `entrypointType<typeof Class>()`, which `@notation/cloudflare/workers` exports. The build doesn't check the marker.
  - `addBindings(worker, bindings)` adds bindings to a Worker from `$worker` or `worker()` from other infra code. The Worker resolves them with its own bindings. `WorkerEnv` doesn't include them. It fails for a name that is bound twice, when it is called from an `onEvaluationEnd` callback, when no resource graph is being collected, and for a Worker from another resource graph.
  - A `@declaration` mark takes an `entryOption` clause, which names the option whose value must be the module's `entry` export.
  - `@notation/resource` exports `evaluationEnded()`, which is `true` once the collection has started to run its `onEvaluationEnd` callbacks, and `captureCallSiteLazily()`.
  - The build reads the name of a default-exported declaration, such as `export default function greeting() {}`. The infra build of a declaration module keeps such a function or class when the declaration uses it, where it dropped it before. The check for type-only exports counts the name as a value.

### Patch Changes

- @notation/utils@0.25.0

## 0.24.1

### Patch Changes

- 02ee5cd: Resource groups can nest. `ResourceGroup.add()` takes a group as well as a resource, so a group that builds on another, such as one that calls `kvJson()`, can hold it with `this.add(kvJson({ ... }))`. A group has at most one parent, and adding a group that already has one, or adding a group to itself or to a group it contains, throws. A group lists the groups added to it in `groups`, and exposes its parent's ref as `parent` and its own as `ref`.

  `ResourceGroupRef` now has a required `parents` field, which lists the groups that contain the group, outermost first, and is `[]` at the top level. Deploy writes it to each record, and rewrites the record without calling the provider when a resource's ancestry changes, as it does when its group changes. `notation viz` draws a nested group as a subgraph inside its parent's, and the dashboard lists groups as a tree.

- Updated dependencies [99eb8e8]
  - @notation/utils@0.24.1

## 0.24.0

### Minor Changes

- cfd0daf: `credentialSourceResource()` in `@notation/resource` builds a source: a value that exists outside notation, such as an environment variable. A source has one credential, `value`, which another resource takes as it takes a token's value. Plan and deploy call the source's `read` for its `revision`, and deploy calls `loadCredential` only when a resource that takes the value is created or updated and deploy holds no value. The credential's version is made from the source's params and its revision, so a new revision updates every resource that takes it. Deploy never replaces a source. `BaseResource` has a `kind` field, `"resource"` or `"credential-source"`.

  `update` receives the value of a credential only when its version differs from the version in the resource's record. Every other credential in `patch` and `params` is `undefined`.

  Deploy no longer replaces a resource to get a credential that has no `rotate`. Plan and deploy fail instead. The error gives the reason that a resource needs the value, and prints two commands: `notation deploy --credential <id>.<credential>@<hash>=<variable>`, which gives deploy a value that the user issues at the provider, from an environment variable, and `notation deploy --replace <id>@<hash>`. The hash of both flags is the instance hash of the resource, so a command copied from another stage fails. `notation plan --credential` plans it and prints the deploy command with the hash. The `unheldCredentials` field of a plan node and the `credential` field of a replace field are removed.

  A resource class can give `rotateManually`, one sentence for each credential without `rotate` that tells the user how to issue a new value at the provider. The error prints it above the `--credential` command.

  `deployment()` in `@notation/core` returns the app and the stage while infra code is evaluated. `notation viz` takes `--stage` and evaluates the infra for it. Without `--stage` or `defaultStage`, it fails with "No stage given".

- 8e240be: A resource class can set `readLagsCreate` in its meta when the provider can report a new resource as not found for a while after `create` returns. Deploy then reads the resource again after a create while the read throws `ResourceNotFoundError`, every 2 seconds, up to the operation attempt limit. Without the flag, that read still fails the create.

  `cloudflare.workers.WorkerScript` and `cloudflare.workers.WorkerSubdomain` set the flag, so a deploy no longer fails when Cloudflare reports a Worker or its workers.dev subdomain as not found straight after creating it. `WorkerScript`'s create no longer waits until it can read the new Worker, and its wait for the list of secrets treats a not-found list as listing no secrets.

- cfd0daf: The old secret sources are removed. Declare a source from `@notation/std/resources` (`sources.Env`, `sources.Dotenv`) or `@notation/infisical/resources` (`InfisicalSecret`) in their place, and pass `source.credentials.value` to the resource that takes the value.

  - `@notation/std`: the `@notation/std/sources` entry point, with `env`, `dotenv` and `getValue`, and the `sources.SourceValue` resource are removed.
  - `@notation/infisical`: the `@notation/infisical/sources` entry point, with `infisical()`, is removed.
  - `@notation/core`: `Source`, `SourceContext`, `declareSecret`, the secret context (`runWithSecretContext`, `secretContext`), `PROMPT_SOURCE`, `SecretPrompt`, `setSecret`, `deleteSecret` and the `promptSecret` option of `deployApp` are removed. `Redacted` and scrubbing stay.
  - `@notation/resource`: `scopedPhysicalName` is removed.
  - CLI: `notation secret set`, `notation secret delete` and `--prompt-secrets` are removed. Deploy no longer asks for a secret's value on the terminal, and `watch` gives its deploys no stdin.
  - `--replace` refuses only a credential source as a source. A resource with no primary key is no longer treated as one.

- 386a2a9: A resource takes a `checks` option beside `config` and `dependencies`. It maps a param name to a Standard Schema that the param's value must pass, in addition to the validator in the class's schema. A check runs after the class's validator, at declaration, at plan and at deploy. It does not run on the result of `read`, `create` or `rotate`, so a value that a read returns is planned as a change. At declaration a check does not run on a collected param, because a contribution can supply a field that config leaves out. A failed check throws `ValueValidationError`, as a failed class validator does. Issues that an unknown value could cause are dropped, as for a class validator. A check that names a field that is not a param fails at declaration with `SchemaStructureError`.

  `validateParams` takes `{ partial: true }` for params that leave out some contributions. The class's validators run on them, and the checks do not. Deploy sets it for the placeholder of a cycle and for a delete-first replace that leaves out the contributions of the resources it deleted. The check runs in the pass that reconciles the resource with its full params.

  `contribute` records the call site in the user's code, and skips frames in node_modules and in the @notation packages, as `declaredAt` does. A contribution that a library makes for the user, such as one from a declaration in `@notation/aws` or `@notation/cloudflare`, now names the user's line in a conflict error. The stack is formatted only when an error or the order of two equal contributions needs the call site. So `CollectContext.contributors` now holds a function for each item, which returns its call site. A custom `collect` function calls it only when a message needs it.

  `diffParams` counts a change between an array and an object at the same path as a change, at any depth. `deep-object-diff` finds no change between `{}` and `[]`, or between `{ "0": "x" }` and `["x"]`. The plan display shows the new value at that path. `changedKeys` counts it too.

### Patch Changes

- Updated dependencies [386a2a9]
  - @notation/utils@0.24.0

## 0.23.0

### Minor Changes

- d1b66f5: `notation deploy --replace <id>@<hash>` replaces a resource whose params have not changed, as a changed param that forces replacement would. The hash is the resource's instance hash in the stage, so a command copied from another stage fails. `notation plan --replace <id>` plans the replace and prints the deploy command with the hash, and `plan --json` adds `instanceHash` to each node with a record. The R2 bucket and the KV namespace refuse a requested replace in `rejectChange`, and `--override-loss-protection <id>` turns that check off for a resource that `--replace` names. The request is saved with the execution, and a resume uses it.
- eddbf36: `$worker` sends a Worker's secrets in the upload of its code. `cloudflare.workers.WorkerScript` has a `Secrets` param, which maps each binding name to where its value comes from. Deploy reads each value and sends it as a `secret_text` binding. Every upload of a Worker reads every secret that has a source, so each source must be available on any deploy that changes the Worker. A secret without a source is sent only when the Worker doesn't have it. A secret that the Worker stops binding is deleted after the upload. A Worker's name is always generated.

  `cloudflare.workers.WorkerSecret` and `cloudflare.workers.WorkerScriptPlaceholder` are removed. A deployment that has these resources in its state is not migrated.

  Deploy fails, before it uploads, when a Worker is in a gradual rollout, as an upload ends the rollout.

  `PhysicalNameRule` no longer has `suppliable`.

### Patch Changes

- @notation/utils@0.23.0

## 0.22.0

### Minor Changes

- 27ddfb5: A resource schema can declare a `credential` property, for a secret that the provider returns only from `create`, such as the value of an API token. Another resource takes it with `resource.credentials.<name>`, and its operations receive the value in their params. Deploy keeps the value in memory only: state, step results and events hold a marker in its place. When a resource that takes a credential needs its value and deploy no longer holds it, deploy calls the credential's `rotate` operation, or replaces the resource when it has none, and then updates every resource that takes the credential.

  `cloudflare.tokens.AccountToken` returns its value as the credential `Value`, and no longer writes a secret itself. It has no `StoreId` param, no `SecretId` output and no `store` dependency. `cloudflare.secretsStore.SecretsStoreSecret` takes either `ValueFrom` or the new param `Value`. `accountToken()` declares the token and a secret `secret:<id>` that takes its value.

  A stack that has an `accountToken()` gets a new token value on its first deploy with this version: deploy creates the secret resource, rolls the token, and writes the new value over the secret. The token keeps its ID.

  Cloudflare rejects the old value once the token is rolled. If that deploy fails after the roll and before it writes the secret, the secret holds a value that no longer works until a deploy succeeds. Run the first deploy with this version when a failed secret write can be fixed and the deploy run again quickly.

  `notation plan` shows each rotation, and a deploy that will fail because a credential has no `rotate` operation and deploy holds no value for it.

### Patch Changes

- @notation/utils@0.22.0

## 0.21.0

### Minor Changes

- c290823: A resource class can set `replaceCreatesFirst` in its meta, in `@notation/resource`. The reconciler then replaces a resource of that class create-first, as it does a class with a `physicalName` param: deploy creates the replacement, and deletes the old resource at the end of the deploy. If the create fails, the old resource stays as it was. Set it when every replace changes the resource's key, so that the replacement can exist beside the old resource.
- ce4a9e1: A `physicalName` rule can have `suppliable: true`, so that the params can supply the name.

  - With `suppliable`, the param is optional in config, and config, a contribution or `deriveParams` can supply it. Without it, the params still can't supply the name.
  - The name in the state record wins over a supplied name, and a supplied name wins over a generated one. So a supplied name names the resource when deploy first creates it, and never renames a resource that exists. A replacement takes the supplied name, or a generated one when the params supply none.
  - Plan shows the supplied name for a resource with no record. It shows the recorded name for a resource with a record, even when the supplied name is unknown at plan, so an unknown supplied name does not show as a replace.

### Patch Changes

- @notation/utils@0.21.0

## 0.20.0

### Minor Changes

- aa8eea2: A resource that is constructed while infra is evaluated is now part of the deployment when no group adds it, such as a top-level `new workers.WorkerScript(...)`. Before, deploy dropped it with no error, and plan showed nothing to create. The resource has `group: null`. When a group adds it later, `add()` sets its group. Adding a resource to two groups, or to one group twice, throws. Before, adding a resource to two groups threw only while a graph was being collected. The error now names the resource's type, its ID and the group it is in. A resource constructed while no graph is being collected joins no graph, as before.

  When a deployed resource moves into a group, out of one, or to another group, deploy now writes the new group to its record without calling `update`. Before, the record kept the old group until the resource next changed.

  Rolling back to an older CLI after a deploy with this version deletes resources. An older CLI does not collect a resource that no group adds. Its next deploy treats the resource as an orphan, because the resource has a record but is not in the graph, and deletes it.

### Patch Changes

- Updated dependencies [a9e3fe4]
  - @notation/utils@0.20.0

## 0.19.0

### Minor Changes

- 19036ae: Deploy needs one new IAM permission, `logs:DescribeLogGroups`, for the log group's read. An authorizer is now looked up with `GetAuthorizers`, which needs `apigateway:GET` on the API's authorizers. A deploy that changes a log group's `kmsKeyId` or `tags` also needs `logs:AssociateKmsKey` or `logs:DisassociateKmsKey`, and `logs:ListTagsForResource`, `logs:TagResource` and `logs:UntagResource`.

  A deploy now takes over a resource that already exists, instead of failing. This recovers a resource that an earlier deploy created but did not record.

  - When a resource's `create` reports that the resource already exists, deploy takes the resource over, for every resource class. It reads the resource, records it with the params that the read returned, and then updates, replaces or keeps it. Every AWS name that Notation makes starts with `<app>--<stage>--`, so a resource with the same key belongs to the same deployment. Deploy does not check who made the resource. Deploy output prints `Took over <id>: it already existed, so deploy read it and now compares it with config` for each takeover.
  - `@notation/resource` adds `ResourceAlreadyExistsError`. A `create` handler throws it when the provider refuses the create because the resource already exists. A provider package should start each resource's name with the app and the stage, with `physicalName` on the name's schema item or with `scopedPhysicalName`, because deploy takes over any resource with the same key.
  - Deploy writes a state record with `lastOperation: "creating"` before it calls a resource's `create`, and replaces it when the create is done. Plan and deploy decide **create** for a resource with a `creating` record, and its dependents plan against unknown outputs. `notation plan` prints `recovers a create that an earlier deploy did not finish` under such a create.
  - `find` now takes only `params`, and `create` no longer receives a token. `find` returns the key of the one resource that a create with those params makes, throws `ResourceNotFoundError` when there is none, and must fail when several match. Deploy calls `find` before every `create` of a class that has `find`, and takes over what it finds. A resource whose key the provider assigns, such as an API Gateway API, is then not made a second time.
  - When the lookup of a create with an unknown outcome finds the resource, deploy takes it over too, and puts what is missing, such as a log group's retention, in the same deploy.
  - After a takeover, deploy updates each param that the resource's `read` does not return, because it cannot tell whether the param matches config. A param whose difference would replace the resource is assumed to match.
  - The create of a replacement does not take over a resource that has the key of the resource it replaces. A replacement with a generated name has a new name, so this applies to a resource whose key stays the same, such as a Cloudflare Worker. This holds when `find` returns the resource before the create, when the provider reports that the resource exists, and when the lookup of a create with an unknown outcome finds it. Deploy fails, and writes the record of the replaced resource back, so the next deploy replaces it again. The rule does not cover a dependent that the replace deleted because it blocks the delete, which deploy creates again later in the same deploy.
  - Deploy fails the create instead of taking a resource over when the provider assigns the resource's key and its class has no `find`, when `find` finds no resource or several, or when the class has no `read`.
  - When create fails and its outcome is not classified as unknown, deploy writes back the record that it started from, or removes the `creating` record when it started from none. This includes a create that the provider refused because the resource exists, when deploy cannot take the resource over. The create of a replacement then writes back the record of the replaced resource.
  - The orphan sweep and destroy delete the resource of a `creating` record by the key that `find` returns or that the record holds. When `find` finds no resource, or no key is known, they remove only the record, and emit a `skip` event with the reason `not-created` or `key-unknown`.
  - When the `creating` record names another key than config, the resource that the unfinished create may have made under the old key is left in the provider. A class with a key that the provider assigns and no `find`, such as API Gateway's `LambdaIntegration`, is created a second time when a create stops before deploy records it.
  - `awsCreate` in `@notation/aws/resources` takes an `alreadyExists` option. API Gateway's `RouteAuth` and `LambdaIntegration` now wrap their `create` in `awsCreate`, so a `CreateAuthorizer` or `CreateIntegration` call that times out or gets a server error has an unknown outcome, and the `creating` record stays. `LambdaIamRole`, `LambdaFunction`, `LambdaPermission`, `LambdaLogGroup`, `LambdaEventSourceMapping`, `eventBridge.EventBus`, `eventBridge.Rule`, `sqs.Queue`, and API Gateway's `Stage` and `Route` report an existing resource as `ResourceAlreadyExistsError`, as does Cloudflare's `WorkerScript`. A Worker with the same name that already exists in the account is now taken over.
  - API Gateway's `Api` and `RouteAuth` are found by name, `Route` by its route key, `sqs.Queue` by its name, and `LambdaEventSourceMapping` by its function and event source. `LambdaEventSourceMapping`'s `find` leaves out a mapping that is being deleted. `Api`, `LambdaFunction`, `LambdaEventSourceMapping` and `sqs.Queue` are no longer tagged with `notation:create-token` when they are created. A resource that an earlier version created keeps the tag, and deploy does not remove it. The read of an `Api` leaves the tag out of `Tags`, so the tag does not replace the API. `LambdaEventSourceMapping` supports one mapping per function and event source.
  - `LambdaLogGroup` gains a `read`, so deploy takes over a log group with the function's log group name. This covers the log group that Lambda makes when a function first logs, and one that a deleted function left. Its update now sets each changed param with its own API call. Before, a change to `kmsKeyId` or `tags` was sent to `PutRetentionPolicy`.
  - `LambdaLogGroup` reports a failure to set its retention policy, after the log group was made, as `ResourceCreationUnknownError`. The EventBridge rule and `sqs.Queue` check that no resource with the name exists before they create it. When the rule's targets can't be put during create, it deletes the rule, and reports a failed delete as `ResourceCreationUnknownError`. `LambdaRolePolicyAttachment` treats a detached policy as deleted.

  Deploy now generates the AWS names of functions, roles, queues, rules, schedules, event buses and APIs, and config cannot set them.

  - **Breaking:** `lambda()`, `$lambda`, `queue()`, `api()`, `eventBus()`, `rule()`, `schedule()` and `eventBridge.bind(bus).defineRule()` no longer take a `name` option. A resource class carries all of the provider's fields, including the name field, but the reconciler generates the name from the resource ID. There is no override for now. If an exact name is needed later, an override will be added then. `jwtAuthorizer()` keeps its `name`, which is unique only within its API, and a Cloudflare Worker keeps its name.
  - A declaration gets a generated name: `<app>--<stage>--<base>-<instance>`. The base is the resource's state key without its type prefix, in lower case, with each run of characters other than `a-z` and `0-9` turned into one `-`. The instance is 8 random hex characters. For example, `$lambda({ id: "todos" })` is named `my-app--prod--todos-1a2b3c4d`, and its role `my-app--prod--todos-role-5e6f7a8b`. Before, they were named `my-app--prod--todos` and `my-app--prod--todos-role`.
  - Deploy generates Lambda's `FunctionName`, the Lambda role's `RoleName`, SQS's `QueueName`, the `Name` of an EventBridge rule, schedule and event bus, and the `Name` of an API Gateway API. A FIFO queue's generated name ends in `.fifo`. A Cloudflare Worker's name does not change.
  - Deploy generates the name when it first creates the resource, and keeps it in state. Later deploys read the name from state. Deploy writes the name in the `creating` record before it calls the provider, so a deploy that stops during the create finds the resource again under the same name.
  - **A resource that is already in state keeps its name.** An upgrade renames nothing. A resource gets a generated name when deploy next replaces it.
  - A replace still deletes the resource first. The replacement of a resource with a generated name gets a new name. So the replacement of such a queue does not wait for SQS to release the old name.
  - A resource that an earlier version named from its `name` keeps that name when you remove `name`, until deploy next replaces it.
  - `notation plan --json` shows a generated name as `{ "$unknown": "after-apply" }` until the resource exists, and for a resource that deploy replaces. A param that takes the name, such as a role policy's `RoleName` or a rule's `EventBusName`, is unknown until then too. The plan of a replace does not list the name among the changed fields.
  - The infra code can't read a generated name. Read it through an output ref, such as `ordersBus.name`.
  - The constructs no longer check that no two declarations get the same AWS name, because a generated name has its own instance. Two Lambda functions whose ids differ only in case, such as `myFn` and `myfn`, are allowed.
  - A generated name that is too long is cut before the instance. With a long app name and a long stage name, the cut removes the whole id, and such names differ only in the instance.
  - `@notation/resource`: a param's schema item takes `physicalName: PhysicalNameRule`, which has `maxLength` and two new fields. `ending` is a function that takes the resource's params and returns the ending of a generated name, such as `.fifo`. `ending` replaces `requiredEnding`, which is removed, and `physicalName` and `scopedPhysicalName` no longer keep an ending when they shorten a name. `base` is a function that maps the resource ID to the base of a generated name, and without it the base is the whole resource ID. The config type leaves out a param with `physicalName`, and plan and deploy throw when `deriveParams` or untyped config supplies it. Deploy always generates it. `generatedPhysicalName` makes the name. A dependent reads the name through an output ref, because config does not hold it. `scopedPhysicalName` stays the tool for a fixed name on a class without `physicalName`, such as a Cloudflare Worker's.
  - **Breaking:** `deploy` in `@notation/reconciler/durable` takes a required `nameScope: { app, stage }`. `deployApp` in `@notation/core` passes the deployment's app and stage.

  Generated names have these limits:

  - A generated name is only in state. If the state record of a resource with a generated name is lost, other than by a deploy that stopped during the create, the next deploy creates a second resource with a new name, and the first stays in AWS.
  - If the create of a queue ends with an unknown outcome and you then turn `fifo` on, state keeps a name without `.fifo`, and deploy fails until you turn `fifo` off again.

- e41a52e: Add two kinds of ref that add no dependency, for resource packages.

  - `resource["~state"].outputRef(key)` reads an output from the target's state record at the start of the deploy, and at plan. It resolves to `undefined` when the target has no record. It reads only a param that is `immutable`, `primaryKey` or `secondaryKey`, or that has `physicalName`, and that is not `hidden`. It throws for any other output. It can only be placed in a contribution: `getDependencies()` throws when config holds one.
  - **Breaking (types):** `BaseResource` gains the members `"~state"` and `isStateRefTarget()`. Code that implements the `BaseResource` interface without extending `Resource`, such as a test double, must add them.
  - A ref from a resource to its own `physicalName` param is filled in with the name before `create`, so the resource is created once and is not a cycle of one.

### Patch Changes

- 3628aa5: Deploy now creates the replacement of a resource with a generated name before it deletes the resource (RFC 0019). The AWS Lambda function, IAM role, SQS queue, EventBridge rule and bus, API Gateway API and the Cloudflare Worker have generated names.

  - A replace creates first when the resource's class has a `physicalName` param. Deploy writes the `creating` record of the replacement and adds the old resource to the record's list of retired instances in the same write. It then creates the replacement, and updates or replaces each dependent with the outputs of the replacement when it reaches it. At the end of the deploy, it deletes each retired instance.
  - Every other replace still deletes first. This includes a Lambda permission and an event source mapping, whose key comes from config or from their parents.
  - A dependent that blocks the delete of a resource that is replaced create-first is no longer deleted first. `blocksDeleteOf` is now used only by a replace that deletes first. For example, when a bus is replaced, each rule on it is replaced create-first too, and the old rules are deleted before the old bus.
  - When the create of the replacement fails, deploy writes back the record of the old resource, and nothing is deleted. When the create has an unknown outcome, the old resource stays retired, and the next deploy resolves the create.
  - A deploy that stops after the create leaves the old resource retired. The next deploy deletes it at its end, after it has updated the dependents that the stopped deploy did not reach.
  - The sweep at the end of a deploy deletes the orphans and the retired instances together, in reverse order of their edges. A record's retired instances are deleted just before the record. A dependent that is no longer in code is deleted before the retired instance that it uses.
  - When the provider refuses to delete a retired instance, the deploy fails and names the resources in code that depend on the resource. The instance stays retired, and the next deploy tries to delete it again. Destroy fails in the same way.
  - `notation destroy` deletes each record after the records that depend on it, by the edges in code, the edges in state, and the edges of the retired instances. It deletes a record's retired instances just before the record. So a dependent that a stopped deploy did not reach is deleted before the retired instance that it uses.
  - A delete-first replace, and the delete of a dependent that blocks it, delete the record's retired instances when deploy reaches the record. `notation plan` shows them just before the replace. A record whose retired instance depends on a resource that is replaced delete-first counts as a dependent that blocks the delete, when its type lists the resource's type in `blocksDeleteOf`.
  - `@notation/state`: a state record gains an optional `retired` list. Each entry holds the old resource's `config`, `params`, `output` and `dependsOn`, and `retiredAt`. Every write to the record keeps the list, and a record that lists retired instances is not removed.
  - An older version of the CLI does not keep the retired list. When it runs against state that this version wrote, a write that it makes to the record, such as a create or a delete-first replace, drops the list. The old resource then stays in the account with no record.
  - `notation plan` prints the order after each replace: `+/- replace ... (create, then delete)` for a create-first replace, and `-/+ replace ... (delete, then create)` for a delete-first one. It prints each retired instance that waits in state as `- delete-retired`, in the order of the sweep, with the time when it was retired, and counts it among the deletes in the summary.
  - `@notation/dashboard`: the resource list marks a resource that has retired instances, and the resource view lists them with the time when each was retired.
  - `notation plan --json` adds `replaceOrder` (`"create-first"` or `"delete-first"`) to each `replace` and `drift-replace` node. A retired instance that deploy deletes is planned as a node with the decision `delete-retired`, the ID of its resource, `retiredIndex`, its position in the resource's list of retired instances, its own params and edges, and `retiredAt`. So the plan can hold several nodes with the same `id`. The `id` and `retiredIndex` together name a retired instance. The deploy decision event carries `replaceOrder` too, and the delete of a retired instance has the reason `retired`.
  - `@notation/resource`: `ResourceDeletion.dependents` lists the retired instances of other resources that depend on the deleted resource. For the delete of a retired instance, it leaves out the dependents in code.
  - Two instances of a resource exist for part of a deploy, so a replace can fail on an account quota that it passed before. A queue that is replaced still loses its messages, at the end of the deploy instead of at the start.
  - @notation/utils@0.19.0

## 0.18.0

### Minor Changes

- 968e03d: A Durable Object namespace is deleted only when it is unprotected in state. Plan and deploy fail, before deploy changes anything, for a change that would delete a protected namespace.

  - `$durableObject({ id, class, protect })` takes `protect`, which defaults to `true`. Plan reads it from the state of the hosting Worker. To delete a namespace, deploy `protect: false` first, which updates the Worker. A later deploy can remove the declaration, remove the Worker, or change the Worker's `id` or `name`.
  - Plan fails when a Worker no longer hosts a protected namespace that it hosted. This covers a removed declaration, and a changed `id`, with or without a changed `class`. Before, deploy deleted the namespace.
  - Deploy moves a namespace, with its objects, when its class export moves to another Worker and the old host still binds the namespace. The new host's upload moves it, using Cloudflare's `expecting-transfer` and `transferred` exports entries. Plan fails when the old host no longer binds a protected namespace whose class moved, when the move also changes the class, and when the new host gets a namespace that another Worker binds in the deploy that renames or deletes another of its namespaces. Deploy fails before any upload when the new host is created in the same deploy, which plan doesn't catch, and when the old host hosts a namespace that Cloudflare doesn't list as SQLite. Before, deploy deleted the namespace on the old host, and the new host got a new, empty namespace.
  - Plan fails when a Worker that hosts protected namespaces is removed or replaced, as when its `id` or `name` changes. Before, deploy deleted the Worker with its namespaces.
  - The check that a namespace doesn't take another namespace's class runs at plan, not during the Worker's upload.
  - `defineOperations` takes `rejectChange(previous, desired, { replace })`. It returns a message to fail plan and deploy with. The resource class and its instances expose it. Plan and deploy call it for each resource that has a state record, and for each orphan that the orphan sweep deletes, with `desired` undefined. `replace` is true when deploy deletes the resource and creates it again, also when a replaced dependency's delete needs it deleted first. `notation destroy` doesn't call it.
  - Deploy now fails with a param's `rejectReplace` message before it changes any resource, when the param's value is known before deploy. Before, deploy failed just before the resource's operation.

### Patch Changes

- @notation/utils@0.18.0

## 0.17.0

### Minor Changes

- 614ce3f: Deploy resources that depend on each other through contributions, as RFC 0011 describes. Before, plan and deploy failed on any dependency cycle.

  - In each loop, deploy picks a placeholder: a member that depends on the others only through its contributions, whose params that those contributions set are optional and don't force a replacement, and whose type has `update`. Deploy creates it without the contributions that refer to the other members, creates the other members, and then updates it with its full params. With drift detection, a placeholder that no longer exists is created again in the first pass. A dry run stops after the first pass, and then reports the decision for each placeholder that has a record.
  - Deploy then applies every member again until no output changes, for at most one pass per member, and at least two. If an output still changes, deploy fails with `ResourceCycleError`, naming the outputs that changed. When no member of a loop can be the placeholder, plan and deploy fail with `ResourceCycleError`, which says why for each member.
  - Deploy replaces a member of a cycle as it replaces any resource, and destroy deletes the members of a cycle in the reverse of their order in deploy. In both, a member is deleted while another member still refers to it, and the orphan sweep does the same for orphans that refer to each other. Each replace of a member adds a pass. A replaced member is created without its contributions that refer to itself, or to a member that the replacement deleted because it blocks the delete, and a later pass updates it. A placeholder's record leaves out the edges to the members it was created without.
  - A type can set `deleteTakesDependents`. Its `delete` then gets a fourth argument, `{ dependents }`: the resources whose state records depend on the deleted resource, which deploy updates or deletes in the same run. A provider that refuses to delete a resource that others refer to can force the delete when every reference comes from a dependent. Exports `ResourceDeletion` from `@notation/resource`.
  - The removal of the record of a dependent that blocks the delete of a replaced resource has the state write key `state:delete:<id>:replace:<replaced id>`, so that two replacements in one deploy can each delete the same dependent.
  - Plan nodes have `cycle` and `placeholder`. Plan plans a member that comes before a replaced member again, so that it shows the update that deploy makes, and `notation plan` prints a line for a placeholder. Plan nodes have `brokenDependents` for a replaced resource whose type sets `deleteTakesDependents`: the declared resources whose records depend on it and that deploy does not delete first. `notation plan` prints them, as their references to the resource are broken from the delete until deploy updates them.
  - Resources have `getFixedDependencies()` and `getContributedParams({ from })`, and `getParams({ excludeContributionsFrom })` returns the params without the contributions that depend on the given resources. Exports `changedKeys` and `forcesReplacement` from `@notation/resource`.
  - `@notation/cloudflare`: a Worker's service binding to another Worker is a contribution to its script's `Bindings`, which is now a collected param. Two Workers can bind each other as services. Cloudflare refuses to delete a Worker that another Worker binds as a service, or whose Durable Object namespace another Worker binds. `WorkerScript` now forces that delete when every Worker that refers to it is a dependent in the deployment, and fails with an error that names the other Workers when one is not. So a Worker that other Workers of the app bind can be renamed, and two Workers that bind each other can be destroyed or removed from code. Workers that each bind a namespace that the other hosts still fail plan. The service bindings now come after the bindings in config, so a Worker whose service bindings came before other bindings is updated once on the next deploy.

- ce76cd5: A runtime module declares the Lambda function that it deploys as, next to the function's code (RFC 0015). The code is written with Lambda's own API, and the module exports `handler`.

  ```ts
  import { $lambda, sqs, type LambdaHandler } from "@notation/aws/lambda";
  import { ordersQueue, refundsQueue } from "../infra/orders";

  export const lambda = $lambda({
    id: "process-orders",
    event: () => sqs.bind(ordersQueue, { batchSize: 5 }),
    policy: () => [refundsQueue.grant(["SendMessage"])],
    env: () => ({ REFUNDS_QUEUE_URL: refundsQueue.url }),
  });

  export const handler: LambdaHandler<typeof lambda> = async (event) => {
    for (const record of event.Records) {
      const { body: order } = await lambda.decode(record);
    }
  };
  ```

  - `$lambda` in `@notation/aws/lambda` declares the function. It takes `id`, `name`, `event`, `env`, `policy`, `runtime`, `timeout` and `memory`.
  - `event` names the AWS service that sends the event. Each service has a function-led form, which makes the resource from the declaration, and an infra-led form, which infra wires: `sqs.bind(queue)` or `sqs.schema(schema)`, `apiGateway.bind(api).defineRoute({ method, path, schema, auth })` or `apiGateway.schema(body)`, and `eventBridge.defineSchedule({ id, schedule })` or `eventBridge.schema(null)`. A schema is any Standard Schema, and every event form has one. An infra-led form always takes a schema argument: `sqs.schema()` and `apiGateway.schema()` take a schema, and `apiGateway.schema(null)` declares a function whose requests have no body. The `schema` option of `defineRoute()` is required in the same way, with `schema: null` for no body. `eventBridge.schema()` takes only `null` for now, as a scheduled event has no detail to validate. The event kinds are `sqs`, `apiGateway`, `apiGateway-jwt` and `eventBridge`.
  - `queue()` takes a required `schema`, so `decode()` validates every SQS message. `queue({ id })` with no schema is a type error, and it throws when infra runs. A queue that takes any JSON body declares a schema such as `v.unknown()`, and `body` is the parsed JSON as `unknown`. Import the schema from a shared module (`files.shared`), as the function loads it.
  - `sqs` is an object with two methods, and it can't be called. `sqs.bind(queue, options)` maps the queue to the function, and `decode()` validates each message with the queue's schema. The options are `batchSize` and `maximumBatchingWindow`. `sqs.schema(schema)` declares a function that receives SQS messages from queues that infra maps to it with `eventSourceMapping()`, and `decode()` validates each message with `schema`.
  - `apiGateway.bind(api).defineRoute()` makes the route when the declaration is built. In the runtime build, the API becomes `{}` and an authorizer in `auth` becomes `{ claims }`. `router()` throws for such a declaration.
  - `jwtAuthorizer({ id, api, issuer, audience, scopes, claims })` in `@notation/aws/api-gateway` declares a JWT authorizer, which owns its API Gateway authorizer. `router(api).withAuthorizer(authorizer)` replaces `withJWTAuthorizer(config)`, and `JWTAuthorizerConfig` and `NO_AUTH` are removed. The routes of `withAuthorizer()` accept only a declaration with `apiGateway.schema(body).authSchema(claims)`, and check that its claims schema is the authorizer's, as an object at runtime and as a type. An authorizer with no claims schema accepts any. `.authSchema()` with no claims schema accepts any authorizer. A plain router's routes accept only a declaration with no `.authSchema()`.
  - `apiGateway.schema(body)` returns an event of the kind `apiGateway`. Its `authSchema(claims?)` method returns the event of the kind `apiGateway-jwt`.
  - `eventBridge.defineSchedule()` makes the rule and the permission when the declaration is built. `schedule()` throws for such a declaration.
  - `env` binds values by name. Deploy sets each one as an environment variable of the function. `lambda.env()` returns them, typed by name, and throws when one is not set. `env` must return an object literal with no spread or computed keys.
  - `lambda.decode(item)` parses the JSON body of an SQS record or an API Gateway request, and validates it with the event's schema. A request body is decoded from base64 if `isBase64Encoded` is set, then parsed as JSON, and the schema validates the parsed value. A body that is not JSON throws a `DecodeError`, so a route that takes text declares a string schema, and the client sends the text as a JSON string. Form and binary bodies are not supported yet. With a body schema, an empty body is validated as `undefined`. With a body schema of `null`, `body` is `undefined`, and a request with a body throws a `DecodeError`. It returns the item with `body` decoded, typed from the item that it receives. For a request through a JWT authorizer, it also returns the JWT claims as a top-level `claims` field, validated with the claims schema, or typed as `JwtClaims` with no claims schema. It leaves `requestContext` as API Gateway sent it, and the handler's event types the claims there as the loose `JwtClaims`. It throws a `DecodeError` when the body or the claims are not valid. The error's `part` is `"body"` or `"claims"`, and the claims are checked first.
  - `policy` adds statements to the function's role.
  - `LambdaHandler<typeof lambda>` types the handler from the event, and `LambdaEnv<typeof lambda>` types the bound variables.
  - `queue.consume()` is removed. Declare the function with `event: () => sqs.bind(queue)`, or map the queue in infra with `eventSourceMapping({ source: queue, target: () => lambda, batchSize })` from `@notation/aws/lambda`.
  - Infra wires the declaration as a function: `eventSourceMapping({ source, target: () => lambda })`, `router(api).get("/todos", () => lambda)` and `schedule({ id, schedule, target: () => lambda })`. A Lambda group from `lambda()` is passed as it is. The wiring runs when infra has finished loading, so a runtime module and the infra that wires it can import each other. `eventSourceMapping()`, `route()`, the router methods and `schedule()` return nothing.
  - Wiring a declaration whose event doesn't match fails: a queue needs an `sqs` Lambda, a route an `apiGateway` Lambda, and a schedule an `eventBridge` Lambda. A Lambda without `event` can be wired to any of them.
  - `eventSourceMapping()` fails for a declaration that maps a queue itself with `sqs.bind(queue)`, and for a declaration with `sqs.schema(schema)` when the queue's schema is another object than `schema`. `eventSourceMapping()` also takes a declaration with `sqs.schema()` only if its schema has the type of the queue's schema, so a mismatch is a type error. A declaration with no `event`, and a Lambda group from `lambda()`, can read any queue.
  - `schedule()` takes `target` in place of `handler`, and the rule sends the EventBridge event unchanged.
  - `APIGatewayJWTProxyEventV2<Claims>` in `@notation/aws/lambda` keeps the whole request context, and `TypedClaimsOverride` is removed.
  - The runtime build resolves `@notation/aws/lambda` to an entry without infra code, through the `notation-runtime` export condition.
  - Lambda IDs are 1 to 64 letters, digits, hyphens or underscores. `lambda()` takes `timeout` and `memory`, and `handler` defaults to `"handler"`.
  - `@notation/aws` recognises a Lambda group by a symbol, not by `instanceof`, so a group from another installed copy of the package passes its checks.
  - `LambdaFunction` in `@notation/aws/resources` collects `Environment.Variables` from several contributors. The deploy fails if the variables are over Lambda's 4 KB limit, and the error names the function.
  - `declaredIn` and `getDeclaredIn` in `@notation/resource` record and read the module of a declaration.

- 8839f28: `resource.outputValue(key)` is now `resource.outputRef(key)`. It returns an object that names a resource and one of its outputs, and does not hold the output, so the old name was misleading. The exports from `@notation/resource` are renamed to match:

  - `OutputValue` is now `OutputRef`.
  - `OutputValueStringError` is now `OutputRefStringError`.
  - `isOutputValue`, `containsOutputValue` and `resolveOutputValues` are now `isOutputRef`, `containsOutputRef` and `resolveOutputRefs`.

- f490162: `perCollection(key, create)` keeps one value for each resource graph that is being collected, so that two graphs collected in one process don't see each other's declarations. It returns `undefined` when no graph is being collected. `@notation/aws` now keeps its claimed AWS names and the default event bus with it. `@notation/cloudflare` uses it too.
- e4f4157: `resource()` now requires `provider`, the name of the package that exports the resource class. Each state record stores it, so that deploy and destroy can delete a record whose type is no longer in code.

  ```ts
  const queue = resource<QueueSchema>({
    type: "aws/sqs/Queue",
    provider: "@notation/aws/resources",
  });
  ```

  This breaks every resource class outside this repository: a class without `provider` fails type checking.

  - A provider is a package or a package subpath that exports resource classes, or namespaces of them. Its entry has a `default` condition in `exports`, so that it can be resolved with `require` conditions. `@notation/aws/resources` and `@notation/std/resources` do both.
  - `planApp`, `deployApp` and `destroyApp` in `@notation/core` load the provider packages of the state records whose type has no class in code. A package that can't be resolved or that throws on import is skipped with a `reconciler.provider.load-failed` warning, and its records stay in state.
  - Before, an orphan whose type was no longer in code was left in place. Deploy now deletes it through the class of its provider package. This removes the limit on renaming an EventBridge bus in the deploy that removes its last rule.
  - A resource whose ID is that of a state record of another type fails plan, deploy and destroy with `ResourceTypeChangedError`, before any change. A provider that changes a resource's type must give it a new ID.
  - State written by an earlier version is not supported, as its records have no `provider`. Destroy the stack with the earlier version before you upgrade.

- f490162: A param's schema item can set `rejectReplace: (previous, desired) => string`. When a change to the param would replace the resource, plan and deploy fail with the returned message, instead of replacing the resource.
- 7eb8766: A resource type can list the types it blocks the delete of, with `blocksDeleteOf` in `resource({ type, ... })`. For example, AWS does not delete an EventBridge bus that has rules, so an EventBridge rule type can list the event bus type:

  ```ts
  const eventBridgeRule = resource<EventBridgeRuleSchema>({
    type: "aws/eventBridge/rule",
    blocksDeleteOf: [EventBus.type],
  });
  ```

  When deploy replaces a resource, it first deletes each dependent whose type lists the resource's type, and each dependent that blocks the delete of one of those in turn. It deletes them in reverse dependency order. Then it deletes the resource and creates it again, and creates the deleted dependents again with the new resource's outputs. Every other dependent stays in place, and deploy updates it when its params change, as before.

  - `blocksDeleteOf` takes resource types. The resource class exposes the list as `blocksDeleteOf`.
  - The dependents are found by the edges in state. An orphan is checked with the registered class of the type in its record, and is deleted before the replaced resource too. An orphan whose type has no registered class is treated as not blocking the delete.
  - A dependent of several replaced resources is deleted and created once. If the deploy stops part way, the next deploy creates each dependent that has no record.
  - The plan shows each deleted dependent as `replace`, with `replacedDependency` set to the ID of the replaced resource. `notation plan` prints `deleted before <id> is replaced` under it.
  - `createPlan` and `planApp` take a `registry`, as deploy does.
  - The delete of a dependent emits lifecycle events with `reason: "dependency-replaced"` and `replacedDependency`.

- 1cce9df: The AWS resource classes move from `@notation/aws.iac` to `@notation/aws/resources`. The standard resource classes move from `@notation/std.iac` to `@notation/std/resources`. `@notation/aws.iac` and `@notation/std.iac` are no longer published.

  ```ts
  import { lambda, sqs } from "@notation/aws/resources";
  import { fs } from "@notation/std/resources";
  ```

  - A provider is a package or a package subpath, such as `@notation/aws/resources`. Deploy and destroy register each resource class among the entry's exports and among the values of each exported namespace, if the class declares that provider. Other exports are ignored.
  - A provider name can contain only letters, digits, `_`, `.`, `~` and `-`, with `@` before a scope and `/` between segments. A segment can't start with a dot.
  - `resourceClasses` is removed from both packages, and `resourceClassesIn` is removed from `@notation/resource`.
  - `@notation/aws/shared` is removed. The handler types, such as `ApiGatewayHandler`, `SqsHandler` and `APIGatewayJWTProxyEventV2`, are exported from `@notation/aws/lambda`. `AwsResourceGroup` is no longer exported.

- 121442b: Notation identifies a deployment by its app and its stage (RFC 0005). You can deploy one codebase to several stages.

  A project needs a `notation.config.ts`:

  ```ts
  import { defineConfig } from "@notation/core/config";

  export default defineConfig({
    app: "my-app",
    entry: "infra/api.ts",
    defaultStage: "dev",
  });
  ```

  - The app and stage names have 1 to 32 characters from `a-z`, `0-9` and `-`. They can't start or end with `-`, or contain `--`.
  - CLI commands take no entry path: `notation deploy --stage prod`.
  - Without `--stage`, a command uses `defaultStage`. If neither is set, the command fails.
  - `--config <path>` chooses a config file. Use one config for each entry point.
  - `watch` exits when the config file changes.
  - `--execution-id` reads the stage from the execution, so `notation deploy --execution-id <id>` resumes a deploy to any stage. The command prints this resume command with the execution ID.
  - The state key is `<app>:<stage>`.
  - AWS names are `<app>--<stage>--<id>`, such as `my-app--prod--todos-getTodos`. If a name is longer than AWS allows, Notation cuts it and ends it with an 8-character hash. Notation does not change a name that you set directly on an `@notation/aws/resources` resource, such as `QueueName`.
  - Lambda IDs can have up to 64 characters, up from 59.

  API changes:

  - `deployApp`, `planApp` and `destroyApp` take `deployment: { app, stage, entryPoint }` in place of `entryPoint`.
  - `NodeDurableRuntime` takes `deployment: { app, stage }` in place of `deploymentId`.
  - `loadProject()` returns `{ config }`. `setConfigFile(path)` chooses the config file, `configPath()` returns it, and `projectRoot()` returns its directory.
  - `resolveDeployment`, `resolveDeploymentIdentity` and `resolveEntryPoint` resolve a deployment from a loaded project. `resolveDeploymentId` returns its state key.
  - `readExecutionDeployment(executionId)` returns the app and stage saved with an execution. `resolveDeployment(project, { execution })` takes the stage from it. `parseDeploymentId` reads a state key back into its app and stage.
  - `collectResourceGraph(evaluate, { scope })` and `getResourceGraph(entryPoint, scope?)` take the app and stage. `physicalName` and `scopedPhysicalName` in `@notation/resource` build the AWS names.

- 4776f9f: `ResourceOperationPendingError` takes a `throttled` option. Set it to `true` when the provider refused the request because of a rate limit. A throttled `read` doesn't report that the resource exists: after a create with an unknown outcome, the reconciler looks the resource up again instead of recording the create as finished.
- 6cec012: Every schema item has a required `value` validator (RFC 0006). It can be any Standard Schema, such as a valibot, Zod, ArkType or Effect schema. The engine calls only `~standard.validate`.

  ```ts
  MaxSessionDuration: {
    propertyType: "param",
    presence: "optional",
    value: v.number(),
  },
  ```

  The validator's output type is the field's type, and TypeScript checks it against the API schema's type for the field. `value` replaces `valueType`, and `typed` is removed.

  The engine validates config when a resource is declared, known params at plan, known params before deploy changes anything, each resource's full params just before its operation, and every `create` and `read` result. An invalid value raises `ValueValidationError`, which names the resource, the field and the call site that declared the resource. A malformed read fails the plan or deploy. A value that holds an unknown, such as a policy document with one output ARN, is validated with the unknown in place, and only the issues that the unknown could cause are dropped.

  The engine also raises `SchemaStructureError` when params hold a field that is not a param, when `create` returns a field that is not computed, when params leave out a required param, or when a required computed field is missing after create or update. A later deploy that finds the output missing from the record reads the resource again, and fails while the output is still missing.

  The resources in `@notation/aws/resources` now reject values that AWS would reject: a value not in the SDK's list for an enum field, an SQS queue attribute outside its range, a `TimeoutInMillis` that is not an integer, and a role policy document that does not follow the IAM policy grammar. `InvocationType` is removed from `LambdaApiPermission` and `LambdaEventBridgeRulePermission`, because `AddPermission` does not accept it and the SDK dropped it.

  Known limit: string-union fields are checked against the SDK's list of values. A value that AWS adds after the pinned SDK version, such as a new Lambda runtime, fails validation. A read that returns such a value fails the plan. It also fails every deploy of the stack, including a deploy with no changes, because drift detection reads each unchanged resource. This lasts until the SDK is bumped, or until RFC 0009 makes malformed reads recoverable. Destroy still works, because delete does not read.

- f490162: The compiler can build Cloudflare Workers and Durable Object namespaces, for a provider package to declare with `$worker` and `$durableObject`.

  - A `@declaration` mark without `entry:` gets no runtime bundle. `compileInfra()` returns such a module with no `entry`. Before, the entry defaulted to `handler`, so a project's own wrapper marked `@declaration` without `entry:` now gets no bundle, and no error. Add `entry: handler` to the mark. An empty `entry:` clause fails the build.
  - The infra strip doesn't follow the names in `runtime:` options. A Durable Object class that `class: Counter` names, and its imports such as `cloudflare:workers`, are left out of the infra build.
  - A `runtime:` option whose value is a name that the module declares or imports, such as `class: Counter`, becomes a function with that name in the infra build, so the declaration can read `config.class.name`. The name is the local name at the call site. Any other value, including a class expression, a method and a global such as `undefined`, becomes a function whose name is `""`. A method option, such as `class() {}`, no longer gives invalid code.
  - The infra build strips each runtime module that has no declaration, as it strips declaration modules. The copy keeps the exports that code that runs at deploy uses, and the statements that they need, across modules. Its other top-level code, including side effects, doesn't run at deploy. Before, such a module ran whole at deploy.
  - A `cloudflare:` import, such as `cloudflare:workers`, that kept code doesn't use is removed. Code that runs at deploy and uses a name from a `cloudflare:` module fails the build, with the file, the name and the module that imports it, such as a declaration with `label: Counter.name`. Before, the build warned, and the infra bundle failed when deploy imported it. A static `cloudflare:` import that is still in the infra bundle, such as `export * from "cloudflare:workers"` in an infra module, fails the build and names the importing file. A dynamic `import()` of a `cloudflare:` module builds without a warning.
  - `infraPlugin()` takes `entryPoint`, the infra entry, which the strip of runtime modules starts from.
  - The mark clause `platform: workerd` builds the runtime bundle for workerd: Rolldown's `neutral` platform, wrangler's conditions and `NODE_ENV` defines, and `cloudflare:` and `node:` imports left external. A bare Node built-in, such as `events`, is imported as its `node:` module, even when an installed package, such as a polyfill, has the same name. A `require()` of a built-in, as in a CommonJS package, gets a module that imports the `node:` module, as wrangler does. The bundle re-exports the module's other value exports besides the entry, such as Durable Object classes, and not the declaration or types. `compileInfra()` returns the module with `platform`.
  - workerd doesn't start a Worker whose module exports a primitive, `null`, `undefined` or a module namespace object. The build fails, with the file and line, for an exported `const` with a primitive initialiser, and for `export * as ns from`, in a `platform: workerd` module.
  - For a `platform: workerd` declaration, the `declaredIn` record also holds `exports` and `starExports`, so the provider can check at plan time that the Worker exports each bound class under its name. `declaredIn()` takes them as a fourth argument, `moduleExports`.
  - The runtime build marks each declaration call `/*#__PURE__*/`, so the bundler drops a declaration that the bundle doesn't use. The runtime half of a declaration function must have no side effects.
  - In watch mode, a runtime bundle reads its module from disk when it builds, so a module that removes an export no longer logs a false build error before the infra rebuild restarts the runtime watcher. A module that loses its declaration, its entry or its entry export writes no bundle, and the last bundle stays.
  - `createRuntimeEntry` is no longer exported from `@notation/build`.
  - `@notation/build` exports `platformOf(name)`, which returns a platform's definition, the type `Platform` of that definition, and `PlatformName`, which is `"node" | "workerd"`. A definition holds a function that returns the runtime bundle's Rolldown options, whether the runtime entry re-exports the module's other exports, and the platform's check of export values. `ModuleAnalyses.fromDisk(file)` analyses a module from its current source on disk.
  - `DeclarationModule` is a union of its valid cases: no entry, an entry on Node, or an entry with `platform` and `exports`. The type of the `declaredIn` record, `DeclaredIn`, has both `exports` and `starExports` or neither. The record's runtime shape is the same.

### Patch Changes

- ae3d823: The packages are built with tsdown instead of tsup. The entry points and their types are at the same paths. Shared code sits in chunks with different names, and imports of Node built-ins keep their `node:` prefix. The `@notation/aws` entry points now share chunks instead of each bundling its own copy, so they share module state.
- d00b769: Plan treats a required output that is missing from a dependency's state record as unknown, as it does for a dependency that hasn't been created. A record written before an output was added to its resource type lacks the output. Before, plan read it as `undefined`, so a dependent's required param was missing, and plan and deploy failed before any change. Now the dependent's params that use the output are shown as unknown. Deploy reads the dependency again, fills in the output and then deploys the dependent.
- e9da750: Plan treats an output ref that `deriveParams` or a function contribution takes from a dependency, such as `deps.fn.outputRef("FunctionArn")`, as it treats any other output ref. When the dependency has no output, or its state record lacks the output, the param is shown as unknown. Before, plan failed with `PendingOutput`.
- 3fefade: `@notation/aws`, `@notation/std`, `@notation/resource` and `@notation/utils` declare `"sideEffects": false`. A bundler can now drop these packages from a Lambda bundle when the runtime code doesn't use them.

  `@notation/aws/resources` constructs each AWS SDK client when it is first used, not when the module loads. `@notation/aws/resources` and `@notation/std/resources` import the project path helpers from the new `@notation/core/paths` subpath, so they no longer load the deploy engine, esbuild, pino and yieldstar.

  The starter template sets `"types": ["node"]` and installs `@types/node`. It used to get the Node types through `@notation/core`.

- ce76cd5: Loading a second copy of `@notation/resource` now throws, with the paths of both copies. Each copy keeps its own resource graph, so resources made through the second copy were missing from the graph that plan and deploy read. Install one version, for example with `npm dedupe`.
- Updated dependencies [ae3d823]
- Updated dependencies [3fefade]
  - @notation/utils@0.17.0

## 0.16.0

### Minor Changes

- 19a9d2e: Collected params: several pieces of code can add to one param.

  - A schema item with `collect` makes its param collected. `collect` combines the config value and every contribution, sorted by content.
  - `resource.contribute(values)` adds to a collected param while infra is evaluated. Contributions close when evaluation ends.
  - `resource.contribute(({ deps }) => values, { deps })` adds values computed from the real outputs of `deps` at deploy. The resource depends on `deps`.
  - `mergeContributions` merges maps key by key. Two contributions that set one key to different values throw `ContributionConflictError`, which names the `file:line` of both `contribute` calls.

  Output values: config can hold a resource's output before the resource exists.

  - `resource.outputValue(key)` returns a token. The holder depends on the resource, and deploy replaces the token with the real output.
  - Turning a token into a string throws `OutputValueStringError`. Compute with outputs in `deriveParams` or a function contribution.

  Plan:

  - A value that waits on an undeployed output shows as unknown at its own path.
  - `deriveParams` and function contributions receive views of their deps. Reading the output of an undeployed dep throws `PendingOutput`, and plan marks the affected params unknown.
  - Plan and deploy fail when a resource depends on a resource that is not part of the deployment. Before, the graph ignored the edge.

  Other:

  - `resource.dependOn(other)` adds a dependency after construction.
  - `onEvaluationEnd(callback)` runs a callback after evaluation, before contributions close.
  - `@notation/utils` adds `sortedJson`, JSON with sorted keys.

- 7d01d51: Migrate the durable runtime to yieldstar 0.8.2.

  - `--execution-id` now reports the recorded error for a `failed` execution instead of replaying it. Start a new deploy to recover.
  - When the workflow throws, the execution releases its deployment hold.
  - The reconciler keeps the properties of a `create` or `read` result that the schema declares. A `Date`, `Map`, `Set` or `bigint` is recorded as it is. A `Buffer` or other class instance fails the step with `WorkflowValueError` (`INVALID_STEP_VALUE`).
  - Databases, executions and tables from yieldstar 0.5 are not migrated.
  - Each create attempt runs as a yieldstar `step.effect`. When the outcome of an attempt is unknown, the reconciler looks the resource up before it calls `create` again. The outcome is unknown after the process stops between `create` and the recorded result, or when `create` throws `ResourceCreationUnknownError`. Create attempt step keys change from `*:create:remote:attempt:<n>` to `*:create:remote:effect:<n>`.

  `@notation/resource` and `@notation/state`:

  - `defineOperations` takes an optional `find(params, token)`. `create` throws the new `ResourceCreationUnknownError` when it cannot tell whether the provider made the resource. `create` receives the attempt's token as its third argument. `Resource.keyOf(output)` returns the key that `output` gives.
  - `DurableValue`, `DurableObject` and `Durable<T>` describe the values the reconciler records. `Resource.toResult` keeps the properties of a provider result that the schema declares.
  - A provider that returns a `Buffer` does not compile. `StateNode` holds durable values, and `ResourceOperationPendingError.callbackContext` is a `DurableObject`.

  `@notation/std.iac` and `@notation/aws.iac`:

  - The Zip and File outputs replace `file` with `fileSha256`.
  - The Lambda's `Code` param is replaced by `CodeFilePath`.
  - The Lambda's `CodeSha256` param holds a base64 SHA-256 of the uploaded bytes instead of a hex SHA-256 of the source. Drift detection no longer reports every Lambda. On the first deploy after the upgrade, each Lambda uploads its code once.
  - An API Gateway API is tagged `notation:create-token` with a hash of its create token, and its read leaves the tag out of `Tags`. A Lambda function gets the same tag. After a create with an unknown outcome, the API is found by the tag, a route by its route key, and a Lambda function by its name and the tag. A function with the same name and without the tag fails the create instead of being taken over. An API, route or Lambda create that times out, loses its connection or gets a server error is looked up instead of failing the deploy.
  - An API Gateway integration or authorizer cannot be looked up. After a create with an unknown outcome, the next deploy can create a second one that Notation does not record or delete. See the API Gateway docs.

### Patch Changes

- Updated dependencies [19a9d2e]
  - @notation/utils@0.16.0

## 0.15.0

### Minor Changes

- bddd9f8: `ResourceGroup.dependencies` and the `dependencies` option of `ResourceGroupOptions` have been removed. Nothing read them, and they could disagree with the actual graph. Edges between groups follow from the dependencies of the resources they contain, since each resource records its group.
- 18c2b4c: Schema items no longer accept `defaultValue` or `propertyType: "derived"`. Nothing read either at runtime, so a `defaultValue` never filled in a missing param. Set the value in params, or compute it with `deriveParams`.
- 83f0de1: `ResourceGroup` now takes its config as its own argument: `super(type, id, config)`. Previously, every key except `id` and `dependencies` was collected into `group.config`, so a config with its own `id` or `dependencies` key lost it to the group.

  `ResourceGroup` and `AwsResourceGroup` take an optional type parameter for the config, so `group.config` is typed. `LambdaGroup`, `ApiGroup` and `ScheduleGroup` use it, and `LambdaGroup.config` is now the `LambdaConfig` itself rather than `{ config: LambdaConfig }`.

- 16a0209: Lambda functions now need an explicit, name-safe `id`. Notation no longer derives one from the handler name and a hash of the code's file path.

  - `lambda()` requires `id`. It must be name-safe: 1 to 59 letters (`A-Z`, `a-z`), digits, hyphens or underscores. These are the characters AWS allows in Lambda function names, and 59 leaves room for the `-role` suffix in the 64-character IAM role name. TypeScript rejects string literals that break the rule and values typed as plain `string`. At runtime, `lambda()` throws an error that names the bad ID.
  - The `config` export of a `.fn.ts` file requires `id`. Each handler gets the ID `<id>-<handler>`, which must also be name-safe. Compilation fails if `id` is missing or the resulting ID isn't name-safe.
  - Declaring two Lambda functions with the same ID in one deployment throws. IDs that differ only in case also clash, because IAM role names ignore case.
  - `@notation/aws/lambda` exports `NameSafe`, `isNameSafe` and `LAMBDA_ID_MAX_LENGTH`, and `@notation/resource` exports `getActiveResourceCollection`.

- b290eb1: Resources and resource groups take their ID as their first argument, ahead of their options:

  ```ts
  // before
  new LambdaIamRole({ id: "todos-role", config: { RoleName: "todos-role" } });
  super("Lambda", { id: config.id, config });

  // after
  new LambdaIamRole("todos-role", { config: { RoleName: "todos-role" } });
  super("Lambda", config.id, config);
  ```

  - A resource's options can be left out when neither `config` nor `dependencies` has a required property: `new TestResource("a")`.
  - `ResourceGroup.addOnce` takes the ID separately: `group.addOnce(LambdaIntegration, id, { dependencies })`.
  - `ResourceOpts` no longer includes `id`.
  - `ResourceGroupOptions` is removed.

  The `@notation/aws` functions, such as `lambda({ id, ... })`, still take an object.

- 7a90e6b: Resource groups now have stable string IDs. Previously, a group's ID was its position in the graph, so adding a group shifted the IDs of every group declared after it, and groups built outside a graph all had the ID `-1`.

  - `ResourceGroup` requires an `id`, a string that must be unique among groups of the same type. Declaring two groups with the same type and ID in one graph throws.
  - `LambdaGroup` uses the lambda's `id`, `ApiGroup` the API's `name`, `RouteGroup` `<api id>-<method>-<path>` and `ScheduleGroup` the schedule's `name`.
  - `ResourceGroup`'s `type`, `id`, `config` and `resources` are read-only.
  - Resources record their group as `resource.group`, a `{ type, id }` pair, or `null` if they are in no group. This replaces `groupId` and `groupType`, in memory and in persisted state. `@notation/resource` and `@notation/core` export the pair's type as `ResourceGroupRef`.
  - The dashboard labels groups by type and ID, such as `Lambda get-todos`, instead of by position.

  State written by earlier versions still loads, deploys and destroys. Its records keep `groupId` and `groupType` until their resource is next created or updated, and the dashboard lists them as ungrouped until then.

- 6508511: Resource groups now expose their key resources as typed fields: `ApiGroup.api`, `LambdaGroup.fn`, `RouteGroup.route` and `ScheduleGroup.rule`. `api()`, `lambda()`, `route()` and `schedule()` return these classes, and route and schedule handlers are typed as `LambdaGroup`.

  `ResourceGroup.findResource` has been removed. Use the typed fields instead.

  `ResourceGroup.addOnce` adds a resource unless the group already has one with the same ID, and returns the one the group holds. Use it for resources that bind two others, such as an API integration, which several call sites may create.

  Two bugs are fixed:

  - When several APIs target the same Lambda function, each API now gets its own integration and invoke permission. Previously, every API reused the first API's integration, and the other APIs had no permission to invoke the function.
  - When several schedules target the same Lambda function, each schedule now gets its own invoke permission. Previously, only the first schedule got one, so the other schedules could not invoke the function.

### Patch Changes

- 6943418: `diffParams` now puts each changed param in `patch` whole, rather than as a nested diff. Changing one Lambda environment variable no longer drops the others, removing all of them now clears them, and an EventBridge rule update no longer sends a rule with no name or targets keyed by index. `@notation/core` drops its unused `deep-object-diff` dependency.

## 0.14.0

### Minor Changes

- 9afdb3c: The reconciler now replaces a resource when a change cannot be applied as an update: a change to an `immutable`, `primaryKey` or `secondaryKey` param, or any change to a resource with no `update` operation. Plans gain `replace` and `drift-replace` decisions with the `replaceFields` that force them, and `notation plan` marks replacements with `-/+`. A replacement deletes the resource and then creates it again, and its dependents plan against unknown params. The comparison lives in `diffParams` in `@notation/resource`, so any engine planning a Notation resource reaches the same decision. Drift now compares only fields present both remotely and in the desired params, and an unset param is treated as absent rather than unknown. The update operation now fails for a resource with no `update`, where it used to skip the change silently.

## 0.13.0

### Minor Changes

- b7119a8: Add durable Yieldstar 0.5.0 deploy and destroy workflows, a resident Node SQLite runtime for CLI execution, versioned event streams, backend-neutral dashboard state, and compiled infrastructure graphs.
- f7e9186: A resource `read` now returns the remote object or throws the tagged `ResourceNotFoundError`. Operations that have started but not settled throw `ResourceOperationPendingError` with their retry delay and optional callback context. The reconciler follows those explicit instructions instead of guessing retry behaviour from provider errors or call-site context.

## 0.12.0
