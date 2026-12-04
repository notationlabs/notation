---
name: implementing-a-blueprint
description: Write a notation resource from a blueprint, starting with a draft from @notation/codegen, or change a resource after its blueprint changes. Use when asked to implement a blueprint as a resource, or to bring a resource up to date with its blueprint.
---

The blueprints live in the blueprints repo. A blueprint is a reference: it holds the facts about the provider. The blueprints repo generates a client from each blueprint, and publishes the blueprints and their clients as `@notation/blueprints`. A client has the blueprint's errors of each call, and a function for each call of a REST API. The resource is notation's code and is edited by hand. The generator only writes a first draft of it.

## Implementing a blueprint

1. Create a git worktree from the `main` branch of the notation repository. Do the work there.
2. Run `node packages/codegen/src/cli.ts <blueprints repo>/blueprints/<id>.json`. It writes the resource module, unless it exists, and then typechecks the package. If the package has no runtime module, add it first, as described in "Adding a provider".
3. Finish the draft by hand:
   - Work through each `TODO`. Check a constraint in the schema, decide what to do about each behaviour, and delete the TODO.
   - Give an error of a call another action where the default is wrong. `send` tries a `retry` error again, `sendCreate` takes over the existing resource after an `already exists` error, and both fail every other error. The draft reads a `not found` error of the read or the delete as the resource being gone. Give an action for an error's kind, such as `{ "not found": "return undefined" }`, or for its code, such as `{ "10052": { message: "..." } }`.
   - Make each call that the create makes after the call in `sendCreate` inside `afterCreate` from `@notation/resource`, such as `await afterCreate(() => setRetention(name, days))`. The resource exists by then, so `afterCreate` turns an error of such a call into `ResourceCreationUnknownError`, and deploy reads the resource and updates it. Without it, a `retry` error of the call would tell deploy that the create made nothing.
   - Check a list of the values of a client's type with `everyValue` from `@notation/resource`, such as `v.picklist(everyValue<BucketStorageClass>()(["Standard", "InfrequentAccess"]))`. The list then fails to compile when it leaves out a value of the type or has another value. The draft writes its value lists this way.
   - Delete the dependencies that the resource doesn't need.
   - Export the resource from the service's `index.ts`, and document it in `docs/providers/<provider>`.
4. Whenever you need a behaviour that the blueprint marks `unknown` or `assumed`, or doesn't hold, it is a gap in the blueprint. Start a subagent for each gap, following `skills/proving-a-behaviour/SKILL.md` in the blueprints repo. Record each result in the blueprint, then change the resource by hand.
5. Write unit tests, and an e2e test that deploys the resource: create, read, update and delete.
6. Report each fact you needed that the blueprint lacked.

## Adding a provider

The provider package's runtime module, `src/api/send.ts`, exports `send` and `sendCreate`. Each takes a function that makes a call, the blueprint's errors of the call, and actions for some of the errors. It looks the error that the call threw up with `match` from `@notation/blueprints`, and acts on its kind with `actOnError` from `@notation/resource`. `sendCreate` also reports a create that may have made the resource as `ResourceCreationUnknownError`. It asks `createMayHaveApplied` from `@notation/resource`, which takes the `callMayHaveApplied` of the blueprint's error when the blueprint gives one. Otherwise the package decides from the error that the call threw: a network failure, a timeout or a server error may have reached the provider. The package owns the module and its tests.

The draft takes a key field from a dependency that gives it. It leaves every other key field except the primary key to config, with a `TODO: derive <Field>`. Derive such a field in `deriveParams` when the provider package already knows it, such as the Cloudflare account from `accountId()` in `src/api/client`.

The draft makes the calls of the create, read, update and delete operations in one of two ways:

- When each of these calls has a `function` in the blueprint, they are calls of a REST API. The draft calls the function of the blueprint's client, such as `getCustomDomain` from `@notation/blueprints/cloudflare/r2/custom-domain`. The client's function sends the call through the provider's transport in the blueprints repo.
- A call of AWS is an AWS SDK command. The draft sends it with the service's client from `src/resources/utils/aws-clients`. The CLI finds the SDK package among the package's dependencies: the one with a command for each call of the blueprint.

A provider that has neither needs a transport in the blueprints repo, and a `function` for each call that a resource makes.

Test a new provider with a blueprint of the provider in `packages/codegen/test`. Run the CLI on the blueprint, and check that the draft typechecks in the package.

## Bringing a resource up to date with its blueprint

The doc comment above the exported resource names the blueprint version that the resource follows.

1. In the blueprints repo, diff the blueprint between that version and the current one.
2. For each change, change the resource by hand, or decide that it doesn't affect the resource.
3. Update the version in the doc comment, and run the resource's tests and e2e test.
