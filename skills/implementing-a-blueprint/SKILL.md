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

1. Create a git worktree from the `main` branch of the notation repository. Do the work there.
2. Run `node packages/codegen/src/cli.ts <blueprint JSON file>`, such as `packages/cloudflare/node_modules/@notation/blueprints-cloudflare/r2/bucket.json`. It writes the resource module, unless it exists, and then typechecks the package. If the provider package has no client of the service, or no error mappers, add them first, as described in "Adding a provider".
3. Finish the draft by hand:
   - Work through each `TODO`. Check a constraint in the schema, decide what to do about each behaviour, and delete the TODO.
   - Check how each call's errors are handled. The draft makes each call in a `try`, and ends each `catch` by throwing what one of the provider package's error mappers returns, described below. Handle an error that the resource treats in its own way before the mapper, such as a `not found` error of a delete, which means the resource is already gone.
   - Make the calls that the create makes after the resource exists, such as setting a log group's retention, in their own `try`, whose `catch` ends with `throw mapToCreatedError(error)`.
   - Check each list of values. The draft checks a value with `v.picklist(values.<field>)` from the blueprint's module. Accept a value that the provider accepts and the blueprint's type doesn't list, such as a lowercase region, in the resource.
   - Delete the dependencies that the resource doesn't need.
   - Export the resource from the service's `index.ts`, and document it in `docs/providers/<provider>`.
4. Whenever you need a behaviour that is missing from the blueprint, or that a note gives the status `assumed` or `unverified`, it is a gap in the blueprint. Start a subagent for each gap, following the proving-a-behaviour skill. Record each result in the blueprint, then change the resource by hand.
5. Write unit tests, and an e2e test that deploys the resource: create, read, update and delete.
6. Report each fact you needed that the blueprint lacked.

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
