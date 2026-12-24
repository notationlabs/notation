---
name: implementing-a-blueprint
description: Write a notation resource from a blueprint, starting with a draft from @notation/codegen, or change a resource after its blueprint changes. Use when asked to implement a blueprint as a resource, or to bring a resource up to date with its blueprint.
---

A blueprint is a reference: it holds the facts about the provider, such as the calls of a resource, the errors of each call and the values that each field accepts. Each blueprint is a JSON file. The Blueprints packages ship the JSON of each blueprint, together with a client of each service that is generated from the service's blueprints:

| Package                              | Holds                                                                                                                                                                                                                                                                 |
| :----------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@notation/blueprints-core`          | `matchError`, `errorMetadata`, and the types of a blueprint's errors, such as `ErrorEntry` and `ErrorKind`                                                                                                                                                            |
| `@notation/blueprints-cloudflare`    | A module for each Cloudflare service, such as `@notation/blueprints-cloudflare/r2` with the `R2` client. The JSON of each blueprint, at its id after `cloudflare/`, such as `r2/bucket.json` for the blueprint `cloudflare/r2/bucket`                                 |
| `@notation/blueprints-aws-<service>` | One package for each AWS service, such as `@notation/blueprints-aws-cloudwatch-logs` with the `CloudWatchLogs` client. The JSON of each blueprint of the service, at the blueprint's name, such as `log-group.json` for the blueprint `aws/cloudwatch-logs/log-group` |

For example, the provider package's `node_modules/@notation/blueprints-cloudflare/r2/bucket.json` is the blueprint that the installed `R2` client follows. Each package also exports the JSON, such as `@notation/blueprints-cloudflare/r2/bucket.json`.

A client has a method for each call of the service, such as `r2.getBucket(input)`. Each method takes the call's `Input` type and returns its `Output` type, such as `GetBucketInput` and `GetBucketOutput`. When a call fails, the method throws the provider's error. `matchError(error, r2.getBucket)` returns the blueprint error of `getBucket` that the error matched, or `undefined`. Each blueprint also has its own module, such as `@notation/blueprints-cloudflare/r2/bucket`, which exports the blueprint's value types and `values`, the list of values of each of them.

The resource is notation's code and is edited by hand. The generator only writes a first draft of it.

## Implementing a blueprint

1. Create a git worktree from the `main` branch of the notation repository, unless you are already in a new one. Do the work there. Read the blueprint without its proofs, which are a large part of the file. Each note keeps its `status`:

   ```sh
   jq 'walk(if type == "object" then del(.proof) else . end)' <blueprint JSON file>
   ```

   Check the test token before you write code. Make a write call of the resource with the credentials that the e2e test uses, and delete what it creates. If the provider refuses the call for a missing permission, tell the user at once, and go on with the rest of the work. Don't merge a resource whose e2e test hasn't passed.

2. Run `node packages/codegen/src/cli.ts <blueprint JSON file>`, such as `packages/cloudflare/node_modules/@notation/blueprints-cloudflare/r2/bucket.json`. It writes the resource module, unless it exists, and then typechecks the package. If the provider package has no client of the service, or no error mappers, add them first, as described in "Adding a provider".
3. Finish the draft by hand:
   - Work through each `TODO`. Check a constraint in the schema, decide what to do about each behaviour, and delete the TODO.
   - Check how each call's errors are handled. The draft makes each call in a `try`, and ends each `catch` by throwing what one of the provider package's error mappers returns, described below. Handle an error that the resource treats in its own way before the mapper, such as a `not found` error of a delete, which means the resource is already gone.
   - Make the calls that the create makes after the resource exists, such as setting a log group's retention, in their own `try`, whose `catch` ends with `throw mapToCreatedError(error)`.
   - Check each list of values. The draft checks a value with `v.picklist(values.<field>)` from the blueprint's module. Accept a value that the provider accepts and the blueprint's type doesn't list, such as a lowercase region, in the resource.
   - Remove from the read each immutable field that isn't a key, unless a replace of the resource loses no data. See "Drift in an immutable field".
   - Set the `default` of an optional field to the blueprint's `readWhenNeverSet` value. Otherwise, a change from no value to that value counts as a change.
   - Write a field with a `requiredWhen` as a union of strict objects when the draft made each part of it optional. Then a config that the provider refuses, or partly ignores, fails before deploy calls the provider.
   - Remove the outputs that change by themselves, such as counts, and the outputs that need another call, unless a user needs them.
   - Convert each value that the provider rewrites to the form that it stores, as described in "Values that the provider rewrites".
   - Check one param against another in `deriveParams`, which runs at plan. The validator of a field sees only that field.
   - Delete the dependencies that the resource doesn't need.
   - Export the resource from the service's `index.ts`, and work through "Files to change with a new resource".
4. Whenever you need a behaviour that is missing from the blueprint, or that a note gives the status `assumed` or `unverified`, it is a gap in the blueprint. Start a subagent for each gap, following the proving-a-behaviour skill. Start them as soon as you find the gap, because live proofs often take longer than the resource. Record each result in the blueprint, then change the resource by hand.
5. Write unit tests, and an e2e test that deploys the resource: create, a second plan and deploy that change nothing, a plan and deploy after a change, update or refused replace, a resource deleted outside notation, a resource that already exists, and destroy. `matchError` compares the error's message as well as its code, so copy the provider's full message into a mock. In an e2e test, pass `--json` to `notation plan` when the test reads the plan.
6. When the e2e test passes, commit, push and open the PR as a draft. CI then runs the full suite while you review. On your machine, run only the tests that the change affects. The full suite takes much longer there than in CI, and slows down every other agent. Don't edit code or build while tests are running, because the tests load the files that you change. A push cancels the CI run before it, so put the last fixes of the code, comments and docs in the same push.
7. Review and finish the PR as the execute-plan skill describes. Two reviews are usually enough for one resource. Do another only when the last one found a bug. After the last change, check that CI passes, and run the e2e test again if the resource changed.
8. When you changed the blueprint, start a subagent that didn't write the change, to review it with the reviewing-a-blueprint skill. Ask it to disprove the new facts against the live API. The first two such reviews each found facts that were wrong although their tests passed.
9. Give each reviewer and blueprint subagent a time limit. When the PR is ready, finish your own report, and list the blueprint work that is still running in it.
10. Report each fact you needed that the blueprint lacked.

### Resources that store data

A replace of a resource such as a bucket, a namespace or an index deletes the data in it. `R2Bucket` and `VectorizeIndex` show how to protect it:

- **Refuse a replace.** Use `rejectReplace` on a field whose change must never replace the resource, such as the account. `--override-loss-protection` can't allow that change. Use the resource's `rejectChange` for a replace that the user may allow with the flag.
- **Don't take over an existing resource.** See the next section.

### Existing resources

A create must fail when the resource already exists and something else may use it, such as a bucket with data, a route with live traffic or a DNS record. If deploy took it over, a later destroy would delete it. These parts of the resource decide this:

- **The create** looks for the resource before the create call, and fails when it exists. Otherwise, deploy may take it over when the outcome of the create call is unknown.
- **The `already exists` error** becomes a plain error. Deploy takes the resource over after a `ResourceAlreadyExistsError`.
- **A provider without an `already exists` error**, such as one where the same PUT creates and updates, would let a create change a resource that something else made. The check before the call is then the only protection.
- **The class has no `find`.** Deploy calls `find` before it calls `create`, and takes over the resource that `find` returns, so the check in the create never runs. The draft has a TODO to write a `find` when the provider assigns the key. Write it only for a resource that deploy may take over. `DNSRecord` shows how a create without a `find` can look for the record itself when the outcome of its call is unknown.

A unit test that calls `create` can't show a takeover by `find`. Test it with a whole deploy against a fake API that already has the resource.

### Values that the provider rewrites

Some providers store a value in another form than the one they receive, such as a host name in lower case or a shorter IPv6 address. The read then differs from the config, and each deploy updates the resource, or replaces it when the field is immutable. When the blueprint doesn't say how a field is stored, send a few unusual values to the provider before you write the schema, and read them back. Convert the config to the stored form in `deriveParams`, as `DNSRecord` does. In the e2e test, deploy such values twice, and check that the second plan has no changes.

Try values that the provider may misread as well as ones that it reformats. For a duration, try a short unit, a unit in upper case, no space and a fraction. Cloudflare accepts a workflow retention of `10 h`, and stores 10 milliseconds. Refuse such a value in the schema.

Space out the calls of a script that sends many values, and leave room for its cleanup. Cloudflare limits the calls of an account, and a script that reaches the limit can't delete what it made.

### A resource that follows another resource

Deploy updates a resource only when one of its own params changes. Some resources also need an update when a dependency changes. For example, a workflow stays on the version that its Worker had when the workflow was last written. Give the dependency an output that changes with it, and the resource a param that takes the output, as `Workflow` does with the `VersionId` of `WorkerScript`.

Return the output from `deriveParams` as a ref, with `deps.<name>.outputRef(...)`. If `deriveParams` reads `deps.<name>.output` and the dependency is replaced, plan doesn't know any derived param, and `rejectChange` can refuse a correct deploy. A `rejectChange` that compares params must also skip values that are unknown at plan, with `isUnknownAfterApply`. Test a whole deploy in which the dependency is updated, and one in which it is replaced.

### Calls that the provider queues

Some providers answer a create or delete before they apply it, so the operation has to wait for the change. `VectorizeMetadataIndex` shows how:

- **Measure first.** Make a change before you write the code, and read the resource every second until it settles. Note how long the change takes, and whether a read returns the old data again after it returned the new data. If it does, wait until two checks in a row show the change.
- **Send the call once.** Throw a `ResourceOperationPendingError` with a callback context, and only read when the next attempt gets that context. `mapToStandardError` drops the context, so turn a failed read during the wait into a pending error that has it. Otherwise, the next attempt sends the call again.
- **Test the interruptions** with a fake API: a deploy that stops during a create or a delete, and a create whose response is lost.

### A wrong name in an update

When a field that names the resource can be updated, check what the provider does with a mistyped value. For example, Cloudflare adds the zone's name to the name of a DNS record that lacks it, so a typo would move a live record. Refuse such a value before the update call.

### Drift in an immutable field

When a read returns an immutable field that differs from the config, deploy plans a replace. It doesn't call `rejectReplace` or `rejectChange` for that replace, so the guards above don't protect the data. Leave such a field out of the read of a resource that stores data, and say in a comment and in the docs which differences deploy doesn't notice. The read can still return the fields that deploy can update.

Also check that the provider returns a field in the form that the config has. For example, Cloudflare returns the dimensions of a Vectorize index that was created from a preset. If the read returned them, each deploy would replace the index.

### Files to change with a new resource

- `src/api/<service>.ts` in the provider package, when the service has no client yet, and `src/resources/index.ts`.
- `packages/codegen/test/installed.test.ts`, which pins the drafts and their type errors. A new client or resource also changes the drafts of other blueprints that refer to it. Remove the type errors that are gone from the list, update the snapshots with `pnpm exec vitest run packages/codegen/test/installed.test.ts -u`, and check that the diff only shows changes that your resource explains.
- The service's page in `docs/providers/<provider>`, with its entry in `docs/site.ts` when the page is new.
- Don't run Prettier on `docs`, because it reformats tables that you didn't change.
- The lists of services and resources in `docs/providers/<provider>/overview.md`, `docs/core/introduction.md` and `docs/internals/<provider>-internals.md`.
- `docs/core/recovery.md` and `docs/internals/durable-execution.md`, when the provider assigns the key and the class has no `find`.
- `CONTRIBUTING.md`, when the e2e test needs another permission.
- A changeset in `.changeset`.

A Worker binding for the resource is separate work. Say in the docs when `$worker` can't bind the resource yet.

### Error mappers

Each provider package exports three error mappers. Each mapper returns the error to throw, and deploy chooses what to do next from the type of that error. A `catch` ends with `throw` and a mapper, such as `throw mapToStandardError(error)`:

| Mapper                            | Use it in the `catch` of                               | Returns                                                                                                                                                                                                                                                |
| :-------------------------------- | :----------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mapToStandardError(error)`       | every call except those below                          | `ResourceOperationPendingError` for a `retry` error, so deploy tries the operation again. The error itself otherwise                                                                                                                                   |
| `mapToStandardCreateError(error)` | the call that creates the resource                     | `ResourceCreationUnknownError` when the create may have made the resource, so deploy looks for it. `ResourceAlreadyExistsError` for an `already exists` error, so deploy takes the existing resource over. What `mapToStandardError` returns otherwise |
| `mapToCreatedError(error)`        | a call that the create makes after the resource exists | `ResourceCreationUnknownError`, so deploy reads the resource and updates it to match the config                                                                                                                                                        |

A mapper reads the blueprint error with `matchError(error)` by default. A `catch` that has already matched the error passes it on:

```ts
try {
  await logs.deleteLogGroup(key);
} catch (error) {
  const known = matchError(error, logs.deleteLogGroup);
  if (known?.kind === "not found") return; // <- the log group is already gone
  throw mapToStandardError(error, { known });
}
```

A mapper never changes the provider's message. Deploy prints the details of the call that failed below the error, such as `Cloudflare POST /accounts/abc/r2/buckets (status 409, code 10004)`, so a resource's message doesn't need to repeat them. A resource throws its own error when the provider's message doesn't tell the user what to do. For example, `R2Bucket` refuses to take over a bucket after an `already exists` error, and says how to resolve the clash.

### A read that fails the schema

Deploy validates each field that a read returns. A field that fails its validator, such as a retention that AWS added after the blueprint, doesn't fail the read. Deploy warns about the field and compares it with the config:

- When deploy can update the field, it plans an update that sets the field to the config's value.
- When changing the field would replace the resource, deploy skips the field, so a bad value never replaces a resource.

So a value list in the schema can stay strict.

## Adding a provider

A provider package needs three things before a draft typechecks:

1. A Blueprints package with the provider's clients.
2. A module that exports a client of each service, constructed once. The draft finds the client by its class:
   - `@notation/cloudflare` exports `export const r2 = new R2({ token: apiToken })` from `src/api/r2.ts`. The client calls `apiToken()` before each call, so a deploy without `CLOUDFLARE_API_TOKEN` fails with notation's message.
   - `@notation/aws` exports `export const cloudWatchLogsClient = lazy(() => new CloudWatchLogs({ region: region() }))` from `src/resources/utils/aws-clients.ts`. Constructing an AWS client reads the AWS config, so the client is constructed on its first call.
3. A module of the error mappers, such as `src/api/errors.ts`. Each mapper delegates to `standardError`, `standardCreateError` or `createdError` from `@notation/resource`. `standardCreateError` takes `outcomeUnknown`, which the provider package decides from the error alone: a network failure, a timeout, a cancelled call or a server error may have reached the provider. When the blueprint's entry for the error sets `callMayHaveApplied`, that value is used instead. A mapper can handle the provider's own signals first, such as Cloudflare's rate limits.

Then add the provider to `LAYOUTS` in `packages/codegen/src/draft.ts`. A layout names the modules that a draft imports: the Blueprints module of a service, the module of its client, and the module of the error mappers. Every draft imports `matchError` from `@notation/blueprints-core`.

The draft takes a key field from a dependency that gives it. It leaves every other key field except the primary key to config, with a `TODO: derive <Field>`. Derive such a field in `deriveParams` when the provider package already knows it, such as the Cloudflare account from `accountId()` in `src/api/client`.

Test a new provider with a blueprint of the provider in `packages/codegen/test`. Run the CLI on the blueprint, and check that the draft typechecks in the package.

## Bringing a resource up to date with its blueprint

The doc comment above the exported resource names the blueprint version that the resource follows.

1. Diff the blueprint JSON of that version with the JSON of the current one, which the Blueprints package ships. The `version` field of the JSON names the blueprint's version.
2. For each change, change the resource by hand, or decide that it doesn't affect the resource.
3. Update the version in the doc comment, and run the resource's tests and e2e test.
