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

1. Create a git worktree from the `main` branch of the notation repository, unless you are already in a new one.
2. Run `node packages/codegen/src/cli.ts <blueprint JSON file>`, such as `packages/cloudflare/node_modules/@notation/blueprints-cloudflare/r2/bucket.json`. It writes the resource module, unless it exists, and then typechecks the package. If the provider package has no client of the service, or no error mappers, add them first, as described in "Adding a provider". Then read the draft together with the blueprint's facts, as described in "Reading a blueprint". Check that the token of the e2e tests has the `permission` of each call that the resource makes. If it lacks one, tell the user at once, and go on with the rest of the work.
3. Finish the draft by hand:
   - Work through each `TODO`. Check a constraint in the schema, decide what to do about each behaviour, and delete the TODO.
   - Check how each call's errors are handled. The draft makes each call in a `try`, and ends each `catch` by throwing what one of the provider package's error mappers returns, described below. Handle an error that the resource treats in its own way before the mapper, such as a `not found` error of a delete, which means the resource is already gone.
   - Make the calls that the create makes after the resource exists, such as setting a log group's retention, in their own `try`, whose `catch` ends with `throw mapToCreatedError(error)`.
   - Check each list of values. The draft checks a value with `v.picklist(values.<field>)` from the blueprint's module. Accept a value that the provider accepts and the blueprint's type doesn't list, such as a lowercase region, in the resource.
   - Remove from the read each immutable field that isn't a key, when a replace would lose data. See "Protecting data and live resources".
   - Set the `default` of an optional field to the blueprint's `readWhenNeverSet` value. Otherwise, a change from no value to that value counts as a change.
   - Write a field with a `requiredWhen` as a union of strict objects, so that a config that the provider refuses fails before deploy calls the provider.
   - Remove the outputs that change by themselves, such as counts, and the outputs that need another call, unless a user needs them.
   - Check one param against another in `deriveParams`, which runs at plan. The validator of a field sees only that field.
   - Delete the dependencies that the resource doesn't need.
   - Export the resource from the service's `index.ts`, and work through "Files to change with a new resource".
4. Whenever you need a behaviour that is missing from the blueprint, or that a note gives the status `assumed` or `unverified`, it is a gap in the blueprint. Start a subagent for each gap as soon as you find it, following the proving-a-behaviour skill, because live proofs can take longer than the resource. Write the tests in a temporary clone of `notationlabs/blueprints`. When a fact is proved, change the resource by hand, without waiting for the blueprint. Don't correct the blueprint yourself, as step 9 explains. Have other subagents try to disprove the new facts, following the reviewing-a-blueprint skill, before you merge a resource that relies on them. Start them as soon as you have the facts, while you still have tests or docs to write, and give unrelated facts to separate subagents that run at the same time. Tell each one what the resource does with the fact, and to test the values and conditions that a user is likely to meet, not every possible value.
5. Write unit tests, and an e2e test that deploys the resource: create, a second deploy that changes nothing, a change, a resource deleted outside notation, a resource that already exists, and destroy. `matchError` compares the error's message as well as its code, so copy the provider's full message into a mock. The e2e tests are skipped without credentials and the run still passes, so check that they ran.
6. When the e2e test passes, open the PR as a draft, so that CI runs the full suite while you review. On your machine, run only the tests that the change affects, such as `pnpm --filter @notation/cloudflare test:e2e r2-bucket-tags` for a single e2e test file.
7. Review and finish the PR as the execute-plan skill describes. If the resource changed after the last e2e run, run it again. Don't merge a resource whose e2e test hasn't passed.
8. Report each fact you needed that the blueprint lacked, with the call, the response and the test that proves it. A claim about the provider in a comment or in the docs needs the same evidence, or a fact in the blueprint. Before you finish, go through each such claim that you added, also in the tests, and find its evidence. If it has none, prove it, limit it to what you observed, or remove it. Also report any blueprint work that is still running.
9. Report every fact that a blueprint lacks or has wrong as a GitHub issue in `notationlabs/blueprints`. A blueprint agent works through these issues and corrects the blueprints, so never push to that repository or open a pull request there, even for a small correction. If you lead the work, creating the issues is your job, also when a subagent found the fact. Unless the blueprints repository or an open issue has the fact by then, create an issue for each blueprint, with the facts, their evidence, the code of the tests, and a link to the PR. If you can't create issues, say so in your report, and put everything in it that the issue needs.

### Reading a blueprint

Read the draft, then the facts, before you change the draft. Run this command on its own, because a tool can cut off a long output. If it's still cut off, write it to a file outside the repository and read all of the file:

```sh
pok show cloudflare/r2/bucket --facts
```

The draft has the types, the requests and a `TODO` for most behaviours. If the generator refuses the blueprint, write the module by hand from the facts. The facts have everything that the blueprint records about the resource, except the sources and tests that prove it. Go through the facts from top to bottom, and decide what each one means for the resource:

| In the facts                               | What to do                                                                                                                                                             |
| :----------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `! verified`                               | Rely on it. Handle it in the resource, tell the user about it in the docs, or decide that it doesn't matter to this resource                                           |
| `! assumed`, `! unverified`                | Don't rely on it. If the resource needs it, it's a gap, as step 4 describes                                                                                            |
| `? disputed`                               | Follow what a test observed, not what the documentation says. The text after the reason gives both sides                                                               |
| `+ tested`                                 | Rely on it as on a verified note. Look here for behaviour that would make the resource report something false, such as an update that the provider accepts and ignores |
| `+ documented`                             | Use it, but expect that the provider can behave differently                                                                                                            |
| `x`                                        | Refuse the input in the schema, when a validator can express it, so that the config fails before deploy calls the provider                                             |
| `constraints`, `limits`                    | Add the ones that apply to a field's value to its validator. Put a limit on the account in the docs only if users are likely to reach it                               |
| `readWhenNeverSet`, `clearRequest`         | Use them for the field's `default`, and for what an update sends when a field is removed from the config                                                               |
| `references`, `whenMissing`, `whenDeleted` | Use them for the order of deletes and for the dependencies                                                                                                             |
| Errors                                     | Check which calls return each error, and copy its full message into the mocks                                                                                          |

The inputs and outputs of the calls are types in the client, such as `dist/r2.d.ts` in the folder of the Blueprints package. Read the ones that the resource uses there.

The facts and these types are all that you need to write the resource. Open an item with `--details` only when you doubt a claim and want to see its test. Put everything that you need in one command, because every turn reads your whole context again:

```sh
pok show cloudflare/r2/bucket --field storage_class --details; pok show cloudflare/r2/bucket --operation delete --details
```

Don't read the JSON file or use `--full`. They repeat the facts with their evidence, at several times the size. Give a subagent the command to run, not a copy of the output.

### Working in a live account

The test account may also run production. Don't change or delete anything that you didn't create, and delete everything that you did create. Don't create anything that is billed, and don't run tests with the tag `cost`. Give these rules to each subagent that calls the provider.

The repository is public. Don't put the account's ID or the names of its other resources in code, commits or pull requests.

### Protecting data and live resources

Some resources store data, such as a bucket, or serve live traffic, such as a DNS record. Deploy must not delete or change one that it shouldn't:

- **A replace that the config asks for.** Use `rejectReplace` on a field whose change must never replace the resource, such as the account. Use the resource's `rejectChange` for a replace that the user may allow with `--override-loss-protection`. `R2Bucket` shows both.
- **A replace because of drift.** When a read returns an immutable field that differs from the config, deploy plans a replace, and calls neither `rejectReplace` nor `rejectChange`. Leave such a field out of the read, and say in the docs that deploy doesn't notice when it differs.
- **An existing resource.** Deploy calls `find` before every create, and takes over what it returns. It also takes over the resource after a `ResourceAlreadyExistsError`. A later destroy then deletes a resource that deploy didn't create. To prevent that, write no `find`, look for the resource at the start of `create` and fail when it exists, and turn an `already exists` error into a plain error. `DNSRecord` shows this, and how `create` recovers when the outcome of its call is unknown.

Test an existing resource with a whole deploy against a fake API, as `workers-route-deploy.test.ts` does. A test that calls `create` never runs `find`.

### Values that the provider rewrites

Some providers store a value in another form than the one they receive, such as a host name in lower case. The read then differs from the config, and each deploy plans a change. When the blueprint doesn't say how a field is stored, send unusual values to the provider before you write the schema, and read them back. Convert the config to the stored form in `deriveParams`, as `DNSRecord` does, and refuse a value that the provider accepts but misreads. In the e2e test, deploy such values twice, and check that the second plan has no changes.

### A resource that follows another resource

Deploy updates a resource only when one of its own params changes. When a resource also needs an update after a dependency changes, give the dependency an output that changes with it, and the resource a param that takes the output. `Workflow` follows the `VersionId` of `WorkerScript` in this way.

Return the output from `deriveParams` as `deps.<name>.outputRef(...)`. When the dependency is replaced, `deps.<name>.output` isn't known at plan, and neither is any param that `deriveParams` returns. For the same reason, a `rejectChange` that compares params must skip unknown values, with `isUnknownAfterApply`.

### Calls that the provider queues

Some providers answer a create or delete before they apply it, so the operation has to wait for the change, as `VectorizeMetadataIndex` does. Before you write the wait, measure how long a change takes, and whether a read can return the old data again after the new data.

Send the call once. Then throw a `ResourceOperationPendingError` with a callback context, and only read when the next attempt gets that context. `mapToStandardError` drops the context, so turn a failed read during the wait into a pending error that has it. Test a deploy that stops during the wait, and a create whose response is lost.

### Files to change with a new resource

- `src/resources/index.ts` in the provider package, and `src/api/<service>.ts` when the service has no client yet.
- `packages/codegen/test/installed.test.ts`, which pins the drafts of all blueprints and their type errors. Update its snapshots with `pnpm exec vitest run packages/codegen/test/installed.test.ts -u`, and check that your resource explains each change.
- The service's page in `docs/providers/<provider>`, with its entry in `docs/site.ts` when the page is new.
- The lists of services and resources in `docs/providers/<provider>/overview.md`, `docs/core/introduction.md` and `docs/internals/<provider>-internals.md`.
- `docs/core/recovery.md` and `docs/internals/durable-execution.md`, when the provider assigns the key and the class has no `find`.
- `CONTRIBUTING.md`, when the e2e test needs another permission.
- A changeset in `.changeset`.

A Worker binding for the resource is separate work.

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

The doc comment above an exported resource names the version of the blueprint that the resource follows. `pok outdated` lists the resources whose blueprint has a newer version installed. Update all resources of a service together, because their blueprints often change together:

1. Run `pok outdated <service>`, such as `pok outdated cloudflare/queues`. It prints the facts that changed since the version that each resource follows, each below the field, call or error that it belongs to. Lines with `-` are gone, and lines with `+` are new. "Reading a blueprint" explains the facts. When the followed version has an older format, the command can't compare it, so check the resource against all facts of the installed version.
2. Decide for each changed fact whether it affects the resource:
   - **A workaround is no longer needed.** Look for code that handles what the blueprint lacked, such as an error that `matchError` didn't know, and for comments that say so. Use the blueprint instead.
   - **The resource does something wrong.** For example, it accepts a value that the provider refuses, treats an error as something else, or reads too soon after a write. Fix it, with a unit test.
   - **A comment, an error message or the docs say something that is no longer right.** Correct them.
   - **The facts moved to another blueprint.** Follow that one, and name it in the doc comment.
   - **It doesn't affect the resource.** Most new facts confirm what the resource does already. Leave the code as it is.
3. Update the version in the doc comment, also when nothing else changed.
4. Run the unit tests and the e2e tests of all the resources that you updated.

An update applies what the new version knows. If you find a question that the blueprint still doesn't answer, report it as an open question, with the code that depends on the answer, and leave that code as it is. Only prove a fact when a change that you make for a changed fact relies on it. Don't measure how often or how long a provider's reads lag, because that takes hundreds of calls and belongs in the blueprints repository.

Don't add features that the resource lacks. Report the ones that the new version makes possible.

When you update a Blueprints package, run the typecheck of the provider package and `packages/codegen/test/installed.test.ts` first, and commit the new snapshots with the update. A changed type can break a resource before you bring it up to date.
