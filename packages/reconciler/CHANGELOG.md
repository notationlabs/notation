# @notation/reconciler

## 0.46.0

### Patch Changes

- Updated dependencies [7e45222]
  - @notation/resource@0.46.0
  - @notation/state@0.46.0
  - @notation/utils@0.46.0

## 0.45.0

### Minor Changes

- 72634d9: A resource's `create` can ask a person for a value, such as a token that only the provider's web page can make. Write `create` as an async generator and call `yield* ask({ page, instructions })`. `deploy` shows the instructions and reads the value without showing or saving it. Without a terminal, the resource fails and prints the instructions. The Blood engine fails the resource too, and names the TypeScript engine, which can ask.
- 4b14242: Add optional AWS services, which you import from `@notation/aws/resources/<service>` after you install the blueprint package of the service. The main services stay in `@notation/aws/resources`. If the package is missing, the import fails with an error that says what to install.

  The first optional service is AWS CodeDeploy, with the package `@notation/blueprints-aws-codedeploy`. Its resource `CodeDeployDeploymentConfig` is **Untested**. It only follows AWS's documentation, and deploy refuses to replace it. It has no Blood version.

### Patch Changes

- Updated dependencies [72634d9]
  - @notation/resource@0.45.0
  - @notation/state@0.45.0
  - @notation/utils@0.45.0

## 0.44.0

### Patch Changes

- @notation/resource@0.44.0
- @notation/state@0.44.0
- @notation/utils@0.44.0

## 0.43.1

### Patch Changes

- 1cf1b76: Use version 0.16.0 of `@notation/durable`. If your project also depends on `@notation/durable`, update it to the same version, because TypeScript doesn't accept a mix of the two.
  - @notation/resource@0.43.1
  - @notation/state@0.43.1
  - @notation/utils@0.43.1

## 0.43.0

### Patch Changes

- 50967ea: Add `dynamodb.Table` to `@notation/aws/resources`, which manages a DynamoDB table with its indexes, stream, encryption, expiry (TTL), point-in-time recovery, deletion protection and tags. Deploy leaves an optional setting alone until config sets it. It refuses to replace a table, because the new table would be empty, unless you override the protection. Deploy doesn't take over a table that it didn't create.
- 6d5a0a9: Fix deploys that dropped a config key called `__proto__` without an error, such as a tag with that name. The provider now receives the key, and plan shows a change to it.

  A contribution to a map can now also set a key such as `constructor`, which failed before with a conflict. A tag or a map entry with such a name is now removed from a Lambda function, a log group or an API Gateway resource when config no longer sets it.

- d15df85: Add `s3.Bucket` and `s3.BucketPolicy` to `@notation/aws/resources`. `Bucket` manages an Amazon S3 bucket with its public access block, object ownership, default encryption, versioning and tags. Deploy leaves a setting alone if config never set it. Notation never deletes objects, and refuses a bucket name that is taken. `BucketPolicy` manages the policy of a bucket, and refuses to replace or delete a policy that it didn't write. The deploying identity needs the `s3` permissions in the AWS S3 docs.
- bc99e59: Add `scheduler.Schedule` to `@notation/aws/resources`, which manages an EventBridge Scheduler schedule. Set its name, its group and the ARN of a role that `scheduler.amazonaws.com` can assume. Deploy updates a schedule in place, and replaces it when its name or group changes. Deploy doesn't take over a schedule that it didn't create.
- bd63be1: Add `sns.Topic` to `@notation/aws/resources`, which manages a standard or FIFO Amazon SNS topic. Deploy generates the topic's name, changes the topic in place and outputs its `TopicArn`. It refuses a topic that already exists, and asks before it deletes a topic with its subscriptions. The deploying identity needs the `sns` permissions in the AWS SNS docs.
- 73444a8: Resource authors can set `untested: true` until they can run a live test. Plan and deploy refuse to replace an untested resource, even with `--override-loss-protection`. You can still update it in place or destroy it.

  Resource authors can use `requireCreateResult: true` with user-chosen keys. After an interrupted create, deploy and destroy refuse to take ownership based on the name alone.

- f930117: Fix deploys that run in a Cloudflare Worker, such as Factory's deployer. Since 0.41.0, each request that creates, changes or deletes a resource failed there with `Invalid redirect value`.
- Updated dependencies [6d5a0a9]
- Updated dependencies [73444a8]
  - @notation/utils@0.43.0
  - @notation/resource@0.43.0
  - @notation/state@0.43.0

## 0.42.0

### Minor Changes

- ce7c99e: **If you use a Cloudflare state store and come from v0.40.0 or earlier, upgrade to v0.41.0 first.** This version can't open a store that v0.40.0 or earlier used last. With v0.41.0, run `notation state deploy`, then `notation plan` for each stage that shares the store. After that, upgrade to this version. If you skipped v0.41.0, the store stops with an error and its data stays as it was. Run `notation state deploy` with v0.41.0 to go on.

  Upgrading from v0.41.0 needs no other step than `notation state deploy`. State in a local file isn't affected.

### Patch Changes

- @notation/resource@0.42.0
- @notation/state@0.42.0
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

- 72038fd: Notation saves the AWS account and region of a stage. `plan`, `deploy` and `destroy` stop before they read or change a resource if `AWS_REGION` or the AWS credentials point to another place. Before, a deploy in another region created a second copy of the resources, and a destroy forgot the original ones.

  A stage from an earlier release gets its account and region from the ARNs in its state. If a record has no ARN and the other records don't help, pass `--confirm-target <account>/<region>` after you have checked where the resource is. If an earlier release already deployed a stage in several regions, run `destroy` in each listed account and region, starting with any retired instances.

  An earlier CLI ignores the saved account and region, so update it on every machine and update `@notation/aws` in each TypeScript project. The Blood CLI needs a new state store for a stage with AWS resources: update `@notation/cloudflare`, let the active deploys of every stage finish, and run `notation state deploy`.

  With the Blood CLI, the TypeScript classes that call the clients of `@notation/aws` stay in the AWS account that the login check found. A profile that switches accounts during `plan`, `deploy` or `destroy` now stops the command. Before, a class of the app could create, change or delete a resource in the other account.

- 72038fd: If you embed the Blood CLI, remove calls to `serveState` and `serveSources`. Blood opens shared state and handles built-in sources directly for Blood apps. Pass the resource list to `sourceSession` and include source `ids` in prefetch requests. The provider graph identifies changes to built-in classes in `customClass`.

  With `serveRequests`, match concurrent replies by `call` number. Unnumbered requests still run in order and their handlers can use the new `ask` callback. Each `serveGraph` request has its own resource outputs. Retry a params request that reads an output in `evaluation.unfinished` after that resource finishes.

  To let stateless drivers use credentials managed by Blood, return the source IDs as `nativeSources` from the `serveStateless` loader. Direct callers of `statelessRun` can pass `ids` and `ask` in the optional second argument.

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

- 72038fd: A worker on this version can continue a deploy or destroy that version 0.40 started. That execution goes on with the old resource IDs, and the next deploy renames them. It leaves out the checks that this version added only where the old version may already have passed them.

  It stops before it changes anything, and says which command to run, in these cases:

  - AWS resources of the stage are in another account or region, or none of them has a known place.
  - The execution would delete data. Version 0.40 never asked for approval.
  - Another run has already renamed the IDs in state.

  This only affects hosts with their own dispatcher. `notation deploy`, `deployApp` and `destroyApp` always start a new execution.

- 72038fd: A failed delete keeps the resource in state. TypeScript providers can throw `ResourceDeletionRefusedError` when the provider definitely rejected a delete. If a read confirms the instance is still there, Notation clears the mark for that attempt.

  After an interrupted delete, plan treats provider-assigned IDs and computed outputs as uncertain. Deploy checks readable resources marked `pendingDelete` before reusing outputs, including through `~state`, even with drift detection off.

  If a replacement loses its reply and lookup returns the original key, Notation keeps both sets of dependencies so destroy can still remove resources in order. Switching engines preserves extra fields on resource records.

- 72038fd: When a provider refuses to delete a resource after deploy rotates its credential, deploy tries to give the running resource the new value. If deploy cannot confirm the resource is still there or cannot update it in place, `reconciler.credential.not-renewed` warns that it may still have a revoked credential.
- 805b6ea: `--replace` now deletes a `KVValue` or `KVJsonValue` before recreating it at the same key. Expect a gap while the key is absent. Changing the key still creates the new value first. For classes with `replaceCreatesFirst` and no generated physical name, deploy deletes first when only `--replace` requires replacement, even if a mutable field changed.
- 72038fd: Make credential values available to plan as well as deploy. A replacement needs the value even if the revision is unchanged. Notation checks sources for the replacement and any dependents it must recreate before deleting them. If the check fails, restore access to the named source and retry. A source that depends on a new or replaced resource must wait until its inputs exist.
- 72038fd: Notation redacts known credential values from source notices and warnings before displaying or recording them. Keep secrets out of diagnostics because Notation can only redact values it knows. If Notation cannot verify that Git ignores a generated dotenv file, it now explains when to initialise a repository.
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [805b6ea]
- Updated dependencies [a4fa6f9]
- Updated dependencies [a4fa6f9]
  - @notation/resource@0.41.0
  - @notation/utils@0.41.0
  - @notation/state@0.41.0

## 0.40.0

### Minor Changes

- 74d0ea4: Declare apps in Blood and run either Blood or TypeScript declarations with either deployment engine. Keep existing resource IDs, SQLite records and shared state when switching. Blood users install the native CLI and simulator with `blood/install.sh`, and apps fetch the package `notation` from Git.

  Lambda updates preserve unchanged credentials and keep secret values out of state. EventBridge `once` schedules require a whole UTC minute between 1970 and 2199.

### Patch Changes

- e037054: Upgrade to `@notation/blueprints-cloudflare` 0.14 and `@notation/blueprints-core` 0.2.2. The client recognises more errors of DNS records and Workers routes.
- Updated dependencies [74d0ea4]
- Updated dependencies [e037054]
  - @notation/resource@0.40.0
  - @notation/state@0.40.0
  - @notation/utils@0.40.0

## 0.39.1

### Patch Changes

- @notation/resource@0.39.1
- @notation/state@0.39.1
- @notation/utils@0.39.1

## 0.39.0

### Patch Changes

- @notation/resource@0.39.0
- @notation/state@0.39.0
- @notation/utils@0.39.0

## 0.38.0

### Minor Changes

- 34fbf20: Notation runs on `@notation/durable` 0.12, which stops an execution that does not repeat its recorded steps when it resumes. Deploy now repeats the steps that obtain credentials, also when a new process resumes it.

  - `NodeDurableRuntime.execution()` can return a `PrunedExecutionRecord`. Check for it before you read fields such as `params` or `outcome`.
  - `NodeDurableRuntime.run()` rejects when durable stops the execution, instead of waiting forever.
  - Let deploys that are running finish before you upgrade. An execution that an earlier version started can stop with an error when this version resumes it. A new deploy then finishes the work.

### Patch Changes

- @notation/resource@0.38.0
- @notation/state@0.38.0
- @notation/utils@0.38.0

## 0.37.0

### Minor Changes

- ba443db: Cloudflare `stateStore()` users can keep their existing configuration. Notation now saves a generated token after creating the Worker and before publishing its first version. Retry an interrupted setup with the same command.

  Custom `ManagedStateStore` implementations must replace `check` and `provision` with `declare({ app, expect })`. Return the URL output reference and a read-only `read()` method. Check the expected version and route status before writing, or require an unpublished endpoint when `expect` is `null`.

### Patch Changes

- Updated dependencies [ba443db]
  - @notation/resource@0.37.0
  - @notation/state@0.37.0
  - @notation/utils@0.37.0

## 0.36.0

### Minor Changes

- 97b31eb: Set `state: false` in `notation.config.ts` to run `notation deploy` without a state store. Import resources from `@notation/std/stateless` and `@notation/cloudflare/stateless` to deploy files, Workers and KV directly against live provider state. Embedded callers can use `deployStatelessApp`.

  Run only one deployment at a time against the same resources. Stateless deployments take no lock and leave resources in place when you remove them from code.

- 97b31eb: Pass `secrets.Dotenv`, `secrets.ApiCredential` or `secrets.Secret` from the respective `/stateless` exports of `@notation/std`, `@notation/1password` or `@notation/infisical` to `stateStore` as `token`. The Cloudflare service contributes a generator through `StatelessSecret.contribute({ initialValue })`. Notation generates and saves a token only when both the store and the credential are missing. Pass a source's `.credentials.value` instead for read-only access.

  In a stateless app, use `initialValue` to initialise a missing credential from a generator or another credential. `secrets.Dotenv` also accepts `value` to follow changes to a source on each deploy. Stateless deployments now fetch fields from the same 1Password item together.

### Patch Changes

- Updated dependencies [97b31eb]
- Updated dependencies [97b31eb]
  - @notation/resource@0.36.0
  - @notation/state@0.36.0
  - @notation/utils@0.36.0

## 0.35.0

### Minor Changes

- db559b5: Deploy warns when it creates a resource again over an earlier create that did not finish and that it can't look up: a class with no `find` whose key the provider assigns, or which has no `read`. The earlier create may have made a resource that no record owns, and the warning, `reconciler.create.repeated`, says to find it at the provider and delete it by hand. Of the shipped classes, `LambdaIntegration` and `AccountToken` are such classes. Before, deploy created again without a word.
- db559b5: The error for a replace or update that deploy decides after it applied a resource, and can't make in the same deploy, now says what it saw. It names the param that changed and the output of another resource that the param takes, and whose change the credential rotation was for. It also says why the replace can't happen now: the records that block the delete, the consumers that already took the resource's credentials, or the credential that deploy doesn't hold. When the rotation was for another resource's change, it says to deploy again now. When it was for the resource's own change, as when the resource is renamed, each deploy rotates again and will likely fail in the same way, so it says to change the code instead. It also says that the resource, and those that the failure leaves as they are, can hold a revoked credential value until a deploy succeeds.

### Patch Changes

- 8b3c641: The consumers of a credential that deploy can rotate now take their turns in batches. Consumers that do not depend on each other decide at once, apply what needs no new value, and then share a single rotation. With 50 consumers and the default concurrency, a deploy that updates them takes about a quarter of the time. A failure of any consumer in a batch stops the batch's rotation, so a consumer that needs a new value is left for the next deploy more often than before.
- 8b3c641: Deploy searches for an order of the deletes of each group of connected loops by itself. A loop that no order removes now fails only the replaces on it, and many independent replaces that each need a switch no longer exhaust the search together: ten of them take 22 graphs instead of more than 1,000. The groups share a budget of 1,000 graphs, where the search used to start again with 1,000 after each time it reached the limit. Building the graph of a large stack also takes about a third of the time it did.
- db559b5: A `VersionConflict` from deploy now says what happened and what to do: the record changed after the deploy read it, which happens when an earlier delivery of the same deploy ran another version of notation, or when something outside the deployment hold wrote the record; run the command again, and a new deploy starts from the record as it is now. Before, it gave only the two versions, which read like a concurrent deploy.
- Updated dependencies [db559b5]
- Updated dependencies [db559b5]
  - @notation/resource@0.35.0
  - @notation/state@0.35.0
  - @notation/utils@0.35.0

## 0.34.0

### Patch Changes

- 9f168f2: Made two deploy errors say what to do when deploying again does not help. When deploy refuses a replace that it decided only after it applied the resource, the error still says to deploy again, and now adds that if the next deploy fails the same way, the configuration or the dependency has to change so that the resource takes the output in a param that an update can change. When deploy cannot order the changes because a retired instance is left from a failed deploy, the error now says that the deploy of the previous version can report a failure and still delete the retired instance.
  - @notation/resource@0.34.0
  - @notation/state@0.34.0
  - @notation/utils@0.34.0

## 0.33.0

### Minor Changes

- 40af5eb: Deploy now creates, updates and replaces resources as a graph. Resources that don't depend on each other change at the same time, up to a limit of 10 by default, which `--concurrency` on `notation deploy` and `notation destroy` sets. A resource that fails no longer stops the deploy: only the resources that need it are left as they are, and deploy then reports every failed and skipped resource together. Events from different resources can interleave.

  **If you write your own resource types:** deploy and destroy used to run one operation at a time, and no longer do. Only a dependency puts two resources in order. If several of your resources change one object at the provider by reading it and writing it back, such as entries in one list, they can now overwrite each other without an error. Make those operations wait for each other, as "Operations that run at once" in the docs on resources shows, or until then deploy with `--concurrency 1`.

  A dependency cycle is applied once: the placeholder is created or replaced without the contributions of the other members, the other members are applied, and the placeholder is then updated with the contributions. Deploy and plan now refuse, before any change, the cycles that this can't apply: members whose types block each other's delete, a placeholder whose type blocks the delete of a member it takes a contribution from, and a member that reads an output of the placeholder that an update can change. Before, such a cycle could fail partway through a deploy.

  When a resource needs a credential that deploy must rotate, the resources that take the same credential still run one at a time, and those that took the old value are updated right after the rotation, now alongside the resources that follow. Resources that take credentials of two producers that share a resource also run one at a time. When one resource needs new values of several credentials, deploy rotates them all before it updates the resources that took the old values, and updates each of those once, with every new value it takes, before it rotates another credential. If a resource that takes a credential fails, deploy no longer rotates that credential for a later resource, since the rotation would revoke the value that the failed resource still uses: the later resource is left as it is and reported. A deploy that was redelivered after a resource received a credential, and before deploy recorded it, now updates that resource in the same deploy rather than the next.

  A resource that moves away, in code, from a resource that the same deploy replaces delete-first is still updated before the delete, as before, and so is a resource that blocks the delete only through other resources that block it. In rare states this order conflicts with the order of the code, and deploy then deletes and creates again the fewest of these resources that resolve the conflict. If it cannot find them after trying 1,000 orders, it fails the replace with an error that says so, and deploys the rest. The placeholder of a cycle that moves away from such a resource gets its update with the contributions before the delete, so the cloud no longer refuses the delete because the placeholder still uses the resource. When the replaced resource joins the placeholder's cycle in the same version of the code, the delete cannot wait for that update. If the placeholder is not replaced too, deploy then fails the replace before it deletes anything, with an error that names the resources and says how to get out of the state, and plan refuses it. A delete-first replace that has to delete records which block each other's deletes in a loop now fails with an error that names them, and plan refuses it before any change. This can happen when a retired instance that an earlier deploy did not delete uses a record that uses its replacement. Before, such a deploy failed partway through. Deploy fails only that resource and the resources that need it, and only if it decides that replace, so the deploy after a failed deploy is not held up by a replace that it does not make. A resource that takes a new dependency waits for a resource that still uses it, directly or through other resources, and blocks its delete, when the new dependency leads back to that resource, so that a failure of that resource does not leave the two in a loop that no later deploy can delete.

  The step keys of deploy have changed, so don't resume a deploy that was interrupted before the upgrade. Start a new one.

- 40af5eb: Deploy's cleanup of orphans and retired instances, and destroy, now run their deletes as a graph. Deletes that don't depend on each other run at the same time. A delete that fails no longer stops the run: only the deletes of the resources it depends on are skipped, and the command then reports every failed and skipped resource together. Events from different resources can interleave. Deploy's cleanup now goes on to a record's later retired instances after the provider refuses to delete one, and, among records that use each other in a loop, a refused delete no longer skips the deletes that the provider would refuse anyway while it is in use. So a deploy no longer gets stuck on two generations of retired instances that block each other by record but not by instance. Destroy, too, deletes a record's later retired instances after a refused one. When the provider refuses several retired instances of a record, the error names each refusal.
- 40af5eb: A computed output in a resource schema can now be marked `immutable: true`, which declares that only a replace changes it. `resource["~state"].outputRef(key)` can read such an output, and also a computed `primaryKey`, which counts as immutable without the flag. Before, `~state` could read only params.

  The types cannot check this claim, so deploy checks it after each update. When an update changes an immutable computed output or a computed `primaryKey`, deploy records the new value and then fails with an error that names the output.

  These AWS outputs are now immutable: `LambdaFunction.FunctionArn`, `Queue.QueueArn`, `LambdaIamRole.Arn` and `RoleId`, `EventBus.Arn`, `DefaultEventBus.Arn`, `EventBridgeRule.Arn`, `LambdaEventSourceMapping.EventSourceMappingArn` and `Api.ExecuteApiSourceArn`.

- 40af5eb: Added the plan decision `keep-orphan`, for a resource that the code no longer declares but that deploy leaves in place. This happens when its class is not available, or when an orphan whose class is not available depends on it. Plan showed these resources as `delete-orphan`, although deploy did not delete them.

### Patch Changes

- 40af5eb: Fixed deploy creating a resource a second time after it was stopped while it read the new resource. This affected resources whose ID the provider assigns and that deploy cannot look up, such as a Cloudflare `AccountToken`. The first resource stayed in the provider, and state had no record of it.

  Deploy now records the ID as soon as the provider returns it, before it reads the resource. The next deploy finishes the read, and destroy deletes the resource by its ID. Every create of a resource that deploy can read makes one more write to the local state store. If deploy stops after the provider made the resource and before the ID is recorded, it still cannot find that resource.

- 40af5eb: Fixed a deploy that was interrupted in its cleanup, and then delivered again, reporting success while an old instance of a resource still had a revoked credential. The second delivery rotates the credential again and can replace the resource again. It now also deletes the instance that this leaves, where it skipped it or failed with a version conflict before.
- 40af5eb: Fixed deploy replacing a resource that plan showed as unchanged. After a credential rotation, deploy updates the resources that took the old value while it applies others. A resource that read an output during such an update could find it missing, such as the ARN of a Lambda function, and was then deleted and created again with the wrong value. Deploy now keeps the outputs from before an update or a replace until it has read all of the new ones. It also reads a resource in a dependency cycle again if its state record lacks an output that the others in the cycle take.
- 40af5eb: Fixed a redelivered deploy that failed with `EFFECT_REQUEST_MISMATCH` when the process stopped while it was creating a resource that takes a credential. The redelivery rotated the credential again, and the create could not continue with the new version, so the resource kept a revoked value until the next deploy. The create now continues with the versions that the first delivery sent. If the resource exists, deploy records it with those versions and then updates it with the new value in the same deploy.
- 40af5eb: Fixed the first deploy of a cycle whose placeholder produces a credential that a new resource outside the cycle takes. When deploy updated the placeholder with its full params, it treated the new resource as one that needed a new value, though it still held the value that the placeholder's create returned. Without `rotate` the deploy failed with an UnobtainableCredentialError, and with `rotate` it rotated the credential on every pass until the cycle failed to settle. Deploy now gives the resource the value it holds.
- 40af5eb: Fixed a resource that takes a credential being left with a revoked value after a deploy was redelivered while its create or update was pending. When the provider's first call applied and reported that it was still in progress, the redelivery rotated the credential again, and the next attempt, which only checks on the earlier call, recorded the new version. Deploy now records the version that the call which applied sent, so the next deploy updates the resource.
- 40af5eb: Fixed a failed update leaving a producer's record without the edges that the resource still has. Before a producer's operation, deploy records each credential that it rotates for a consumer, and that write also gave the record the dependencies in code. When the operation then failed, the resource still used what it had dropped in code, but state said it did not, so a later destroy or replace could delete a dependency first and the provider refused. The credential write now keeps the record's dependencies, and the operation writes the new ones when it succeeds.
- 40af5eb: Fixed a resource that takes a credential being left with a revoked value after a deploy was redelivered. When a deploy stopped after the provider call that created or updated the resource, and before deploy recorded it, the redelivery rotated the credential again and recorded the new version, while the resource still held the old value. Later deploys then found nothing to change. Deploy now records the version that the provider received, so the next deploy updates the resource. This also covers a create whose outcome was unknown and whose lookup found the resource.
- 40af5eb: Plan and deploy now fail when a credential is placed in a param that only a replace changes: one that is `immutable`, `primaryKey` or `secondaryKey`, or any param of a resource without `update`. This covers config and contributions. Before, each new version of the credential replaced the resource that took it, also one that held data, and a rotation for any other consumer of the credential made a new version. With `rejectReplace` on the param, the replace failed after the rotation had revoked the resource's value. An existing config of this kind now fails at plan with an error such as `worker cannot take the credential Value of token in name: name is a param that only a replace changes, and each new value of the credential would replace worker. Take the credential in a param that an update can change.` Move the credential to a param that an update can change.
- 40af5eb: Fixed a resource that takes the same credential in two fields keeping a revoked value in one of them. When an update rotated the credential, such as a drift update for a field that the remote lost, deploy sent only the fields that had changed, but recorded the new version for every field. The other field kept the old value, which the rotation had revoked, and later deploys found nothing to change. The update now sends every field that takes the rotated credential.
- 40af5eb: Fixed a deploy that succeeded and left a resource with an old output of another resource. A credential rotation updates the resources that took the credential before, and that update can change an output, such as the `RevisionId` of a Lambda function. A resource that had read the output earlier in the same deploy kept the old value until the next deploy. Deploy now updates or replaces that resource again, and then the resources that read its outputs. Plan shows these changes. If deploy can replace a resource for this reason right after it created it, plan shows the resource as a replace and not as a create. If deploy cannot make the change at that point, for example because another resource blocks the delete for a replace, it fails for that resource, finishes the others, and says to deploy again.
- 40af5eb: Fixed a resource that takes a credential keeping an old value after deploy took it over. When deploy found a resource that it had not created, such as one whose create was never recorded, it recorded the current version of the credential, although a read cannot show which value the resource holds. Later deploys then found nothing to change. Deploy now updates the resource with the value after it takes it over.
- 40af5eb: Fixed destroy failing when the code has a dependency cycle that deploy cannot create. Deploy still refuses such a cycle. Destroy now deletes what the last successful deploy created, without a fix to the code first.
- 40af5eb: Fixed deploy not reporting that an update changed an output whose schema says that it is immutable, when the read after the update also lacked a required output. Deploy recorded the changed value before it had compared it, so the next deploy found no difference. It now reports the change once the read is complete.
- 40af5eb: Fixed deploy and destroy writing state after they lost the deployment hold. If the hold was lost while a provider call was running, for example because a long-running host aborted the deploy, the result of the call was still written to state. State now keeps what it had before the call, and the next deploy or destroy recovers from that. A create whose outcome is not known is also no longer looked up after the hold is lost.

  The lease from `keepDeploymentHold` has a new property, `lost`, which is true once the process knows that the hold is lost.

- 40af5eb: Fixed deploy deleting a resource that it had just said it would keep. When the code no longer declares a resource and its class is not available, deploy leaves the resource in place, with the resources that it depends on, and warns about it. If the resource was in a cycle, deploy could still delete the other members. It now decides what to keep before it deletes anything.
- 40af5eb: Plan no longer fails with a validation error such as `Invalid links for c` when a producer of a credential is deleted and created again because it blocks the delete of a resource that is replaced, and a new resource takes the producer's credential. Plan no longer shows a rotate for such a producer, which gets new credentials when it is created again.
- 40af5eb: Fixed plan leaving out what deploy does after it creates a resource again that was deleted outside notation. Plan showed a resource that uses it as unchanged, but the new resource has new outputs, such as an ID, and deploy then updated or replaced the one that uses it. Plan now shows these as possible changes.
- 40af5eb: Fixed plan leaving out a replace of a resource in a dependency cycle. Deploy reads the resource that it applies first in a cycle for drift, also when the code changes it. If that resource was gone, or a param that forces a replace had changed outside notation, deploy created it again, and replaced the resources that use it. Plan showed only an update. It now reads the resource too and shows the replaces.
- 40af5eb: Fixed plan leaving out a replace that deploy could make because of drift. If a resource takes an output that an update of another resource may change, plan showed an update. But if the output did not change, deploy compared the resource with the provider, and replaced it if a field that only a replace can change had drifted. Plan now reads such a resource too, and shows the replace as "changed outside notation, may force replacement".
- 40af5eb: Fixed plan leaving out replaces that deploy could make. An update can change an output of a resource, and another resource can take that output in a param that forces a replace. Plan used the old output and showed no change. It now shows the second resource with "unknown, may force replacement", and also the resources that deploy would delete or replace because of it. This includes a param of the updated resource, as the provider can return another value than the one that deploy sent.

  A plan can now show more possible changes after an update. An output or param whose schema says that it is immutable is not affected.

- 40af5eb: Fixed plan not showing that deploy may delete the resource of an unfinished create. If a deploy stops during a create, and the code then changes the key or another field that forces a replace, the next deploy finds the resource and replaces it. Plan showed only a create. It now shows a replace that may be made, with `mayTakeOver` set.
- 40af5eb: Fixed deploy reporting success while a resource still had values from an interrupted update. This happened when the resource was replaced after the interrupted update, the provider refused to delete the old instance, and destroy then deleted the new instance and kept the old one in state.

  The next deploy now sends every param of such an instance again. State does not show whether an update was interrupted, so this update also runs when nothing was lost. It can rotate a credential that the resource takes.

- 40af5eb: Fixed deploy deleting a resource that it had just created, for a type that replaces create-first with a key from code. If the key changed from `old` to `new`, the delete of `old` failed, and the code went back to `old`, deploy created `old` and then deleted it in its cleanup. State still listed it. With a `KVValue`, this happened if the key was deleted by hand, as the error of the failed create suggests.
- 40af5eb: Fixed deploy getting stuck on the replaced instances of a cycle's members. When a deploy replaced two members of a cycle and both replacements were created first, the cleanup deleted the old instances in the order they were stored. If that put first an instance that the other still used, and the other's type blocks that delete, the provider refused it, and every later deploy tried the same order. The cleanup now deletes first the instance that blocks the delete of the other.
- 40af5eb: Fixed a `~state` ref failing when its target has an output named `$unread`. Deploy took that output for a failed read.

  In `@notation/resource`, an entry of `RecordedOutputs`, which `getParams` and `planParams` take as `recordedOutputs`, is now `{ outputs }` for a target with outputs, in place of the outputs themselves.

- 40af5eb: Fixed deploy refusing every later deploy after a failed read, when a resource that refuses to be replaced takes an output that was not read. Deploy assumed that the output had changed, refused the replace before it made any change, and so never finished the read. It now finishes the read first, and refuses the replace only if the value did change. The other resources are deployed.
- 40af5eb: Fixed deploy and destroy losing track of a resource after a create or update that did not finish cleanly.

  - If the outcome of an update is not known, state now records the dependencies and fields that it may have changed. A later deploy or destroy does not delete a dependency that the resource may still use, and the next deploy sends those fields again, even if the code has gone back to the old values.
  - If the code changes before an unfinished create is recovered, deploy now looks for the resource under the params that the create sent.
  - If a create or update succeeds and the read after it fails, state now records the change. The next deploy finishes the read without repeating the change. Until then, resources that read its outputs are not deployed with old or missing values.

- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
  - @notation/state@0.33.0
  - @notation/resource@0.33.0
  - @notation/utils@0.33.0

## 0.32.1

### Patch Changes

- @notation/resource@0.32.1
- @notation/state@0.32.1
- @notation/utils@0.32.1

## 0.32.0

### Patch Changes

- 99c1dac: A deploy that stopped after the provider made a resource, but before it recorded the resource, no longer leaves the resource orphaned. The next deploy reads the resource before it creates it again, and takes it over if it exists. Before, the next deploy created the resource again and relied on the provider to report that it exists, so a resource that refuses to take over an existing resource, such as a Cloudflare `WorkerScript` or `R2Bucket`, failed every later deploy. The read runs only for a resource with a "creating" record whose class has `read` and whose key is made only of params.
- 99c1dac: A create that made the resource and then stayed pending until it ran out of attempts no longer leaves the resource orphaned. Such a create, such as an `R2CustomDomain` that waits for its certificate or a `WorkerScript` that waits for its deployment, now keeps its "creating" record, and its error says that the create remained pending, that the resource may exist, and that the next deploy checks for it. The next deploy reads the resource and takes it over. Before, the create cleared the record, so the next deploy created the resource again and failed because it exists. A create counts as having made the resource when its last pending attempt carried a callback context. A create that stays pending with no callback context, such as one that is rate limited, made nothing, and still writes back the record that it started from.
- Updated dependencies [99c1dac]
  - @notation/utils@0.32.0
  - @notation/resource@0.32.0
  - @notation/state@0.32.0

## 0.31.0

### Minor Changes

- 2fac64b: Keep the deployment hold with a lease. The hold record now names the holding execution and the time its lease ends (`{ executionId, expiresAt }`). A run takes the hold when it is free or the lease has expired, and otherwise waits until the holder changes or the lease runs out. `keepDeploymentHold` (`@notation/reconciler/durable`) renews the lease every 15 seconds from the host process, for 60 seconds at a time. `deploy` and `destroy` now require its result as the `lease` option, and check it before each step inside the hold. A run whose hold another execution took, or whose host released it, fails with `DeploymentHoldLostError` and never takes the hold back. Remove `clearDeploymentHold`: a hold whose holder has stopped expires. A hold written before this change reads as an expired lease. Remove the second reconcile of a resource whose replayed operation did not receive a rotated credential, and `findCredentialsNotReceived`.

### Patch Changes

- @notation/resource@0.31.0
- @notation/state@0.31.0
- @notation/utils@0.31.0

## 0.30.0

### Minor Changes

- 91cae50: A `"param"` schema item can declare `default`: the value that the remote holds when the param is unset. Plan and drift detection fill it into the desired params and the state params wherever they leave the param unset, and never into a read. With `default: null`, a param left unset in config is compared with a read that returns `null`, so drift notices a field that was set outside Notation, and plans an update whose `patch` holds `null`. The params that operations receive are not filled.

  Diffing compares a `null` param, and still skips an `undefined` one. `null` means that the field is known to be unset, and `undefined`, or a missing key, means that the param is not managed, or that the read did not return it. A read should return `null` for a field that the remote has unset.

- 91cae50: A read whose field fails the resource's schema no longer fails the plan or the deploy. Deploy warns about each such field, such as `! read lambda:orders:log-group aws/lambda/LambdaLogGroup returned an invalid retentionInDays (...)`, and emits a `reconciler.read.invalid-value` event. Drift then compares the field with the config. When the resource can update the field, deploy plans an update that sets it to the config's value. When changing the field would replace the resource, drift skips the field, so an invalid value never replaces a resource. The read's value is saved in the state's output.

  When an operation fails with an error of a Blueprints client, or an error whose chain of `cause` has one, deploy prints the call that failed below the error, such as `Cloudflare POST /accounts/abc/r2/buckets (status 409, code 10004)`. The `reconciler.operation.lifecycle` event of the error has the call's details in `errorCall`.

### Patch Changes

- Updated dependencies [047890f]
- Updated dependencies [91cae50]
- Updated dependencies [91cae50]
  - @notation/resource@0.30.0
  - @notation/state@0.30.0
  - @notation/utils@0.30.0

## 0.29.0

### Minor Changes

- d657c95: `credentialSourceResource()` takes an optional operation, `prefetch(sources, context)`. Plan and deploy call it once for each class of source, with every source of the class that depends on no other resource and whose params are known, before they plan or change any resource. The other sources are fetched by their own `read`. Deploy calls it inside the deployment hold, in each delivery of the deploy workflow until one call has succeeded. A later delivery of the deploy workflow, such as a resume or a wake after a retry delay, calls it once at the first `read` or `loadCredential` that runs, and does not call it when it replays every `read` and loads no value. `destroy` does not call it.

  - `prefetch` returns `{ prefetched, failed }`. The engine keeps `prefetched` in memory until the plan or deploy ends, and passes it as `context.prefetched` to the `read` and `loadCredential` of each source of the class that depends on no other resource. It never writes it to the journal or to state.
  - When `failed` is not empty, plan and deploy throw one `SourcePrefetchError`, which lists every failed source with its scrubbed message. In a plan, or in the call at the start of a deploy, nothing has changed at this point. In a later delivery, resources can have changed before it.
  - `context.notify(message)` emits a `reconciler.source.notice` event, which pretty output shows as `… <message> (<type>)`.

### Patch Changes

- Updated dependencies [d657c95]
  - @notation/resource@0.29.0
  - @notation/state@0.29.0
  - @notation/utils@0.29.0

## 0.28.1

### Patch Changes

- @notation/resource@0.28.1
- @notation/state@0.28.1
- @notation/utils@0.28.1

## 0.28.0

### Minor Changes

- b9606bb: A failed operation's error is printed once. Before, the CLI printed the `✗` line of the operation, then printed the same error again with its stack and cause.

  - The reconciler sets `reportedOperation` on an error when it emits the error's `✗` event. The field gives the operation, the resource ID, and the credential for `rotate` and `load`. It survives the durable runtime's copy of the error. `findReportedError` returns the error, or the first error in its cause chain, that has the field. `@notation/core` exports it.
  - The CLI prints one line for a reported error, such as `notation destroy stopped because delete router-bucket failed.`. When another error wraps the reported error, such as an `UnobtainableCredentialError` with the deploy command to run, the CLI also prints that error's message. It prints any other error in full, with its stack. `NOTATION_DEBUG=1` prints every error in full.
  - `watch` no longer prints `Deploy exited with code 1` with a stack after a failed deploy. The child process prints the error. `deployInChild` resolves with the child's exit code instead of rejecting.

### Patch Changes

- @notation/resource@0.28.0
- @notation/state@0.28.0
- @notation/utils@0.28.0

## 0.27.1

### Patch Changes

- c149ffe: When a create's outcome stays unknown after the last attempt, the error now gives the error that the last attempt ended with, in its message and as its cause. Before, it said only `The outcome of effect "…" is still unknown after 10 attempts`. The last attempt can be a create, such as a `docker push` that timed out, or a lookup that failed. A lookup that reports an unknown status without throwing gives no error, so the message stays as before.
  - @notation/resource@0.27.1
  - @notation/state@0.27.1
  - @notation/utils@0.27.1

## 0.27.0

### Patch Changes

- @notation/resource@0.27.0
- @notation/state@0.27.0
- @notation/utils@0.27.0

## 0.26.0

### Minor Changes

- fec8033: `notation deploy`, `destroy` and `plan` print pretty output on a terminal or in CI (when `CI` is set and is not `false` or `0`), and JSON otherwise. When neither `--json` nor `--pretty` is passed and the output is JSON, the CLI prints a line on stderr that says so. `@notation/cli` requires Node 22.13 or later.

  `createLoggerReconcilerSubscriber` prints the same one-line format as the CLI and takes an optional `style` function. The style function receives the event's level, so colours follow the stream the line is written to. `formatReconcilerEvent` is replaced by `formatPrettyEvent`. The subscriber no longer prints a separate "Took over …" line. `deployApp`, `destroyApp` and `planApp` use this subscriber when the caller passes no emitter, so their default output changes too.

  A skipped read or delete emits only the `skip` event. It no longer emits `success` afterwards. `OperationLifecycleEvent["reason"]` is the union `OperationLifecycleReason`.

### Patch Changes

- Updated dependencies [5436b53]
- Updated dependencies [c8f08a2]
  - @notation/resource@0.26.0
  - @notation/state@0.26.0
  - @notation/utils@0.26.0

## 0.25.0

### Patch Changes

- Updated dependencies [cf72708]
  - @notation/resource@0.25.0
  - @notation/state@0.25.0
  - @notation/utils@0.25.0

## 0.24.1

### Patch Changes

- 02ee5cd: Resource groups can nest. `ResourceGroup.add()` takes a group as well as a resource, so a group that builds on another, such as one that calls `kvJson()`, can hold it with `this.add(kvJson({ ... }))`. A group has at most one parent, and adding a group that already has one, or adding a group to itself or to a group it contains, throws. A group lists the groups added to it in `groups`, and exposes its parent's ref as `parent` and its own as `ref`.

  `ResourceGroupRef` now has a required `parents` field, which lists the groups that contain the group, outermost first, and is `[]` at the top level. Deploy writes it to each record, and rewrites the record without calling the provider when a resource's ancestry changes, as it does when its group changes. `notation viz` draws a nested group as a subgraph inside its parent's, and the dashboard lists groups as a tree.

- Updated dependencies [99eb8e8]
- Updated dependencies [02ee5cd]
  - @notation/utils@0.24.1
  - @notation/resource@0.24.1
  - @notation/state@0.24.1

## 0.24.0

### Minor Changes

- cfd0daf: `credentialSourceResource()` in `@notation/resource` builds a source: a value that exists outside notation, such as an environment variable. A source has one credential, `value`, which another resource takes as it takes a token's value. Plan and deploy call the source's `read` for its `revision`, and deploy calls `loadCredential` only when a resource that takes the value is created or updated and deploy holds no value. The credential's version is made from the source's params and its revision, so a new revision updates every resource that takes it. Deploy never replaces a source. `BaseResource` has a `kind` field, `"resource"` or `"credential-source"`.

  `update` receives the value of a credential only when its version differs from the version in the resource's record. Every other credential in `patch` and `params` is `undefined`.

  Deploy no longer replaces a resource to get a credential that has no `rotate`. Plan and deploy fail instead. The error gives the reason that a resource needs the value, and prints two commands: `notation deploy --credential <id>.<credential>@<hash>=<variable>`, which gives deploy a value that the user issues at the provider, from an environment variable, and `notation deploy --replace <id>@<hash>`. The hash of both flags is the instance hash of the resource, so a command copied from another stage fails. `notation plan --credential` plans it and prints the deploy command with the hash. The `unheldCredentials` field of a plan node and the `credential` field of a replace field are removed.

  A resource class can give `rotateManually`, one sentence for each credential without `rotate` that tells the user how to issue a new value at the provider. The error prints it above the `--credential` command.

  `deployment()` in `@notation/core` returns the app and the stage while infra code is evaluated. `notation viz` takes `--stage` and evaluates the infra for it. Without `--stage` or `defaultStage`, it fails with "No stage given".

- 8e240be: A resource class can set `readLagsCreate` in its meta when the provider can report a new resource as not found for a while after `create` returns. Deploy then reads the resource again after a create while the read throws `ResourceNotFoundError`, every 2 seconds, up to the operation attempt limit. Without the flag, that read still fails the create.

  `cloudflare.workers.WorkerScript` and `cloudflare.workers.WorkerSubdomain` set the flag, so a deploy no longer fails when Cloudflare reports a Worker or its workers.dev subdomain as not found straight after creating it. `WorkerScript`'s create no longer waits until it can read the new Worker, and its wait for the list of secrets treats a not-found list as listing no secrets.

- 386a2a9: A resource takes a `checks` option beside `config` and `dependencies`. It maps a param name to a Standard Schema that the param's value must pass, in addition to the validator in the class's schema. A check runs after the class's validator, at declaration, at plan and at deploy. It does not run on the result of `read`, `create` or `rotate`, so a value that a read returns is planned as a change. At declaration a check does not run on a collected param, because a contribution can supply a field that config leaves out. A failed check throws `ValueValidationError`, as a failed class validator does. Issues that an unknown value could cause are dropped, as for a class validator. A check that names a field that is not a param fails at declaration with `SchemaStructureError`.

  `validateParams` takes `{ partial: true }` for params that leave out some contributions. The class's validators run on them, and the checks do not. Deploy sets it for the placeholder of a cycle and for a delete-first replace that leaves out the contributions of the resources it deleted. The check runs in the pass that reconciles the resource with its full params.

  `contribute` records the call site in the user's code, and skips frames in node_modules and in the @notation packages, as `declaredAt` does. A contribution that a library makes for the user, such as one from a declaration in `@notation/aws` or `@notation/cloudflare`, now names the user's line in a conflict error. The stack is formatted only when an error or the order of two equal contributions needs the call site. So `CollectContext.contributors` now holds a function for each item, which returns its call site. A custom `collect` function calls it only when a message needs it.

  `diffParams` counts a change between an array and an object at the same path as a change, at any depth. `deep-object-diff` finds no change between `{}` and `[]`, or between `{ "0": "x" }` and `["x"]`. The plan display shows the new value at that path. `changedKeys` counts it too.

### Patch Changes

- cfd0daf: `cloudflare.secretsStore.SecretsStoreSecret` takes its value from a credential only, in `Value`, which is required. `ValueFrom` and `StageScoped` are removed. Deploy names the secret `<app>--<stage>--<resource id>-<8 hex characters>`, cut to 255 characters, so config can't set `Name`. Delete always deletes the secret. `cloudflare.tokens.AccountToken` is named in the same way, cut to 120 characters.

  Each entry of `cloudflare.workers.WorkerScript`'s `Secrets` is a credential, such as `source.credentials.value`. State holds a marker for each one. A create sends every secret. An update sends only the secrets whose credential has a new version, and Cloudflare keeps the others.

  `$worker`'s `bindings` takes a credential, which it binds as a `secret_text` binding (a `string` in the handler), and a `SecretsStoreSecret`, which it binds as a `secrets_store_secret` binding (a `SecretsStoreSecret` in the handler). `$worker` fails for an output ref that is not a credential.

  `secret()`, `accountToken()`, `workerSecret()`, `secretsStore.bind()`, `BindableSecret`, `SecretsStoreGroup` and the `@notation/cloudflare/secrets-store` and `@notation/cloudflare/tokens` entry points are removed. Declare a `SecretsStore`, an `AccountToken` and a `SecretsStoreSecret` from `@notation/cloudflare/resources` in their place.

  A drift update compares credentials with the read of the remote, so it receives the value of a credential that the remote lost, such as a Worker secret deleted outside notation. A read can return the credential markers of the params that it received.

- cfd0daf: The old secret sources are removed. Declare a source from `@notation/std/resources` (`sources.Env`, `sources.Dotenv`) or `@notation/infisical/resources` (`InfisicalSecret`) in their place, and pass `source.credentials.value` to the resource that takes the value.

  - `@notation/std`: the `@notation/std/sources` entry point, with `env`, `dotenv` and `getValue`, and the `sources.SourceValue` resource are removed.
  - `@notation/infisical`: the `@notation/infisical/sources` entry point, with `infisical()`, is removed.
  - `@notation/core`: `Source`, `SourceContext`, `declareSecret`, the secret context (`runWithSecretContext`, `secretContext`), `PROMPT_SOURCE`, `SecretPrompt`, `setSecret`, `deleteSecret` and the `promptSecret` option of `deployApp` are removed. `Redacted` and scrubbing stay.
  - `@notation/resource`: `scopedPhysicalName` is removed.
  - CLI: `notation secret set`, `notation secret delete` and `--prompt-secrets` are removed. Deploy no longer asks for a secret's value on the terminal, and `watch` gives its deploys no stdin.
  - `--replace` refuses only a credential source as a source. A resource with no primary key is no longer treated as one.

- Updated dependencies [cfd0daf]
- Updated dependencies [386a2a9]
- Updated dependencies [8e240be]
- Updated dependencies [cfd0daf]
- Updated dependencies [386a2a9]
  - @notation/resource@0.24.0
  - @notation/utils@0.24.0
  - @notation/state@0.24.0

## 0.23.0

### Minor Changes

- d1b66f5: `notation deploy --replace <id>@<hash>` replaces a resource whose params have not changed, as a changed param that forces replacement would. The hash is the resource's instance hash in the stage, so a command copied from another stage fails. `notation plan --replace <id>` plans the replace and prints the deploy command with the hash, and `plan --json` adds `instanceHash` to each node with a record. The R2 bucket and the KV namespace refuse a requested replace in `rejectChange`, and `--override-loss-protection <id>` turns that check off for a resource that `--replace` names. The request is saved with the execution, and a resume uses it.
- eddbf36: `$worker` sends a Worker's secrets in the upload of its code. `cloudflare.workers.WorkerScript` has a `Secrets` param, which maps each binding name to where its value comes from. Deploy reads each value and sends it as a `secret_text` binding. Every upload of a Worker reads every secret that has a source, so each source must be available on any deploy that changes the Worker. A secret without a source is sent only when the Worker doesn't have it. A secret that the Worker stops binding is deleted after the upload. A Worker's name is always generated.

  `cloudflare.workers.WorkerSecret` and `cloudflare.workers.WorkerScriptPlaceholder` are removed. A deployment that has these resources in its state is not migrated.

  Deploy fails, before it uploads, when a Worker is in a gradual rollout, as an upload ends the rollout.

  `PhysicalNameRule` no longer has `suppliable`.

### Patch Changes

- Updated dependencies [d1b66f5]
- Updated dependencies [eddbf36]
  - @notation/resource@0.23.0
  - @notation/state@0.23.0
  - @notation/utils@0.23.0

## 0.22.0

### Minor Changes

- 27ddfb5: A resource schema can declare a `credential` property, for a secret that the provider returns only from `create`, such as the value of an API token. Another resource takes it with `resource.credentials.<name>`, and its operations receive the value in their params. Deploy keeps the value in memory only: state, step results and events hold a marker in its place. When a resource that takes a credential needs its value and deploy no longer holds it, deploy calls the credential's `rotate` operation, or replaces the resource when it has none, and then updates every resource that takes the credential.

  `cloudflare.tokens.AccountToken` returns its value as the credential `Value`, and no longer writes a secret itself. It has no `StoreId` param, no `SecretId` output and no `store` dependency. `cloudflare.secretsStore.SecretsStoreSecret` takes either `ValueFrom` or the new param `Value`. `accountToken()` declares the token and a secret `secret:<id>` that takes its value.

  A stack that has an `accountToken()` gets a new token value on its first deploy with this version: deploy creates the secret resource, rolls the token, and writes the new value over the secret. The token keeps its ID.

  Cloudflare rejects the old value once the token is rolled. If that deploy fails after the roll and before it writes the secret, the secret holds a value that no longer works until a deploy succeeds. Run the first deploy with this version when a failed secret write can be fixed and the deploy run again quickly.

  `notation plan` shows each rotation, and a deploy that will fail because a credential has no `rotate` operation and deploy holds no value for it.

### Patch Changes

- 524adee: `notation deploy`, `destroy` and `plan` print JSON when stdout is not a terminal, and pretty output on a terminal. `--json` and `--pretty` choose the format. Pretty output prints each reconciler event as one line with a status symbol, and leaves out noop decisions. A deploy without `--json` still asks for secret values when stdin is a terminal.
- Updated dependencies [27ddfb5]
  - @notation/resource@0.22.0
  - @notation/state@0.22.0
  - @notation/utils@0.22.0

## 0.21.0

### Minor Changes

- c290823: A resource class can set `replaceCreatesFirst` in its meta, in `@notation/resource`. The reconciler then replaces a resource of that class create-first, as it does a class with a `physicalName` param: deploy creates the replacement, and deletes the old resource at the end of the deploy. If the create fails, the old resource stays as it was. Set it when every replace changes the resource's key, so that the replacement can exist beside the old resource.
- ce4a9e1: A `physicalName` rule can have `suppliable: true`, so that the params can supply the name.

  - With `suppliable`, the param is optional in config, and config, a contribution or `deriveParams` can supply it. Without it, the params still can't supply the name.
  - The name in the state record wins over a supplied name, and a supplied name wins over a generated one. So a supplied name names the resource when deploy first creates it, and never renames a resource that exists. A replacement takes the supplied name, or a generated one when the params supply none.
  - Plan shows the supplied name for a resource with no record. It shows the recorded name for a resource with a record, even when the supplied name is unknown at plan, so an unknown supplied name does not show as a replace.

### Patch Changes

- Updated dependencies [c290823]
- Updated dependencies [ce4a9e1]
  - @notation/resource@0.21.0
  - @notation/state@0.21.0
  - @notation/utils@0.21.0

## 0.20.0

### Minor Changes

- a9e3fe4: Secrets take their values from sources, part 2 of RFC 0017. Notation writes a secret's value to its store, and never records the value.

  - `secret({ id, source, key })` from `@notation/cloudflare/secrets-store` takes its value from a source. `@notation/std/sources` exports `env`, which reads `process.env`, and `dotenv(path)`, which reads a `.env` file relative to the project root. `source` and `key` are given together. Each secret with a source has a `SourceValue` resource, `value:<id>`, which records the secret's id, the source's name, the key and a version. `env` and `dotenv` have no versions, so their secrets are written on every deploy. A source's `version` may return `undefined` for one key, which is then written on every deploy too. Plan and deploy fail when the source doesn't have the key.
  - A secret without a source takes its value from a hidden prompt, when deploy creates it. With no terminal, or with `--json`, deploy fails with the command that sets the secret. `notation watch` asks at each deploy that needs the value. Plan never asks, and notes that deploy will. A secret without a source that already exists is recorded without asking.
  - `notation secret set <id>` writes a secret's value, read from a hidden prompt or from stdin. `notation secret delete <id>` deletes a secret, and needs `--yes` without a terminal. Both refuse an API token's secret.
  - `SecretsStoreSecret` now requires `ValueFrom`, and its create and update write the value.
  - `Redacted` from `@notation/core` holds a secret value. Turning it into a string or JSON throws, and `console.log` prints `Redacted(<hidden>)`. A source implements the `Source` interface from `@notation/std/sources`, and a resource reads a value with `getValue(id)`.
  - The reconciler removes every secret value that the process read from the errors of operations before it records them, and the CLI removes them from the error that it prints when a command fails.

### Patch Changes

- aa8eea2: A resource that is constructed while infra is evaluated is now part of the deployment when no group adds it, such as a top-level `new workers.WorkerScript(...)`. Before, deploy dropped it with no error, and plan showed nothing to create. The resource has `group: null`. When a group adds it later, `add()` sets its group. Adding a resource to two groups, or to one group twice, throws. Before, adding a resource to two groups threw only while a graph was being collected. The error now names the resource's type, its ID and the group it is in. A resource constructed while no graph is being collected joins no graph, as before.

  When a deployed resource moves into a group, out of one, or to another group, deploy now writes the new group to its record without calling `update`. Before, the record kept the old group until the resource next changed.

  Rolling back to an older CLI after a deploy with this version deletes resources. An older CLI does not collect a resource that no group adds. Its next deploy treats the resource as an orphan, because the resource has a record but is not in the graph, and deletes it.

- Updated dependencies [aa8eea2]
- Updated dependencies [a9e3fe4]
  - @notation/resource@0.20.0
  - @notation/utils@0.20.0
  - @notation/state@0.20.0

## 0.19.0

### Minor Changes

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

- Updated dependencies [3628aa5]
- Updated dependencies [19036ae]
- Updated dependencies [e41a52e]
  - @notation/state@0.19.0
  - @notation/resource@0.19.0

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

- Updated dependencies [968e03d]
  - @notation/resource@0.18.0
  - @notation/state@0.18.0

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

- 35206ce: The durable runtime package is now `@notation/durable` 0.9.0. It replaces `yieldstar`, `@yieldstar/core` and `@yieldstar/sqlite-runtime`. An application that composes `deploy` or `destroy` in its own workflow must import from `@notation/durable` instead:

  - `yieldstar` becomes `@notation/durable`.
  - `@yieldstar/core` becomes `@notation/durable/runtime`.
  - `@yieldstar/sqlite-runtime/node` becomes `@notation/durable/sqlite/node`.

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

### Patch Changes

- ae3d823: The packages are built with tsdown instead of tsup. The entry points and their types are at the same paths. Shared code sits in chunks with different names, and imports of Node built-ins keep their `node:` prefix. The `@notation/aws` entry points now share chunks instead of each bundling its own copy, so they share module state.
- d00b769: Plan treats a required output that is missing from a dependency's state record as unknown, as it does for a dependency that hasn't been created. A record written before an output was added to its resource type lacks the output. Before, plan read it as `undefined`, so a dependent's required param was missing, and plan and deploy failed before any change. Now the dependent's params that use the output are shown as unknown. Deploy reads the dependency again, fills in the output and then deploys the dependent.
- aa5b5d9: Plan and deploy replace a resource whose type has no `read` and whose state record lacks a required output. Before, plan and the deploy check failed with `SchemaStructureError`, though the replace deletes the resource and creates it again, and the create writes the output. This also applies to a resource that deploy deletes before it replaces a dependency. Plan and deploy still fail when the deploy would leave the resource unchanged or update it.

  When an immutable param of such a resource takes an output of a replaced dependency, plan can't know the output, so the replace is only possible. Plan passes in this case. Deploy replaces the resource if the output changes. If the output stays the same, deploy leaves the resource unchanged, and it fails when it reaches the resource.

  Deploy now checks such a resource when it reaches it, not in the check before any change. When the decision is update, deploy fails before it calls the resource's `update`.

- 4776f9f: `ResourceOperationPendingError` takes a `throttled` option. Set it to `true` when the provider refused the request because of a rate limit. A throttled `read` doesn't report that the resource exists: after a create with an unknown outcome, the reconciler looks the resource up again instead of recording the create as finished.
- Updated dependencies [ae3d823]
- Updated dependencies [614ce3f]
- Updated dependencies [ce76cd5]
- Updated dependencies [d00b769]
- Updated dependencies [8839f28]
- Updated dependencies [f490162]
- Updated dependencies [e9da750]
- Updated dependencies [e4f4157]
- Updated dependencies [f490162]
- Updated dependencies [7eb8766]
- Updated dependencies [1cce9df]
- Updated dependencies [3fefade]
- Updated dependencies [ce76cd5]
- Updated dependencies [121442b]
- Updated dependencies [4776f9f]
- Updated dependencies [6cec012]
- Updated dependencies [f490162]
  - @notation/resource@0.17.0
  - @notation/state@0.17.0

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

- 35196ff: Each state record stores the IDs of the resources it depends on in `dependsOn`. Deploy and destroy delete orphans in reverse order of these edges, so removing a construct such as a Lambda deletes its policy attachment before its role. A resource whose edges change but whose params do not has only `dependsOn` rewritten, with no provider call. Records written before this change have no edges until the next deploy writes them, and until then are deleted in storage order. Destroy deletes orphans before the resources in the desired set, so an orphan is deleted before a resource it depends on. When an orphan's type is not registered, the orphans it depends on are kept too, and in destroy so are the resources in the desired set that it depends on. `reconciler.orphan-deletion.skipped` names them in `keptDependencies`. A plan node lists `dependsOn` sorted and deduplicated. `CreateResourceParams` and `UpdateResourceParams` take a required `dependsOn`.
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
- Updated dependencies [35196ff]
- Updated dependencies [7d01d51]
  - @notation/resource@0.16.0
  - @notation/state@0.16.0

## 0.15.0

### Minor Changes

- 7a90e6b: Resource groups now have stable string IDs. Previously, a group's ID was its position in the graph, so adding a group shifted the IDs of every group declared after it, and groups built outside a graph all had the ID `-1`.

  - `ResourceGroup` requires an `id`, a string that must be unique among groups of the same type. Declaring two groups with the same type and ID in one graph throws.
  - `LambdaGroup` uses the lambda's `id`, `ApiGroup` the API's `name`, `RouteGroup` `<api id>-<method>-<path>` and `ScheduleGroup` the schedule's `name`.
  - `ResourceGroup`'s `type`, `id`, `config` and `resources` are read-only.
  - Resources record their group as `resource.group`, a `{ type, id }` pair, or `null` if they are in no group. This replaces `groupId` and `groupType`, in memory and in persisted state. `@notation/resource` and `@notation/core` export the pair's type as `ResourceGroupRef`.
  - The dashboard labels groups by type and ID, such as `Lambda get-todos`, instead of by position.

  State written by earlier versions still loads, deploys and destroys. Its records keep `groupId` and `groupType` until their resource is next created or updated, and the dashboard lists them as ungrouped until then.

### Patch Changes

- Updated dependencies [bddd9f8]
- Updated dependencies [18c2b4c]
- Updated dependencies [83f0de1]
- Updated dependencies [16a0209]
- Updated dependencies [b290eb1]
- Updated dependencies [7a90e6b]
- Updated dependencies [6508511]
- Updated dependencies [6943418]
  - @notation/resource@0.15.0
  - @notation/state@0.15.0

## 0.14.0

### Minor Changes

- 9afdb3c: The reconciler now replaces a resource when a change cannot be applied as an update: a change to an `immutable`, `primaryKey` or `secondaryKey` param, or any change to a resource with no `update` operation. Plans gain `replace` and `drift-replace` decisions with the `replaceFields` that force them, and `notation plan` marks replacements with `-/+`. A replacement deletes the resource and then creates it again, and its dependents plan against unknown params. The comparison lives in `diffParams` in `@notation/resource`, so any engine planning a Notation resource reaches the same decision. Drift now compares only fields present both remotely and in the desired params, and an unset param is treated as absent rather than unknown. The update operation now fails for a resource with no `update`, where it used to skip the change silently.

### Patch Changes

- Updated dependencies [9afdb3c]
  - @notation/resource@0.14.0
  - @notation/state@0.14.0

## 0.13.0

### Minor Changes

- b7119a8: Add durable Yieldstar 0.5.0 deploy and destroy workflows, a resident Node SQLite runtime for CLI execution, versioned event streams, backend-neutral dashboard state, and compiled infrastructure graphs.
- f7e9186: A resource `read` now returns the remote object or throws the tagged `ResourceNotFoundError`. Operations that have started but not settled throw `ResourceOperationPendingError` with their retry delay and optional callback context. The reconciler follows those explicit instructions instead of guessing retry behaviour from provider errors or call-site context.

### Patch Changes

- Updated dependencies [b7119a8]
- Updated dependencies [f7e9186]
  - @notation/resource@0.13.0
  - @notation/state@0.13.0

## 0.12.0

### Minor Changes

- Add `notation plan` command backed by a serializable `Plan` and
  `Reconciler.plan()`, surfacing the deploy/destroy operations a run would
  perform before executing them.

  Also bumps dependencies to clear all outstanding security advisories and
  upgrades the core toolchain: TypeScript 6, Vite 8, Vitest 4, and glob 13.

### Patch Changes

- @notation/resource@0.12.0
- @notation/state@0.12.0
