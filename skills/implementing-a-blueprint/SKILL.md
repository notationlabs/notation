---
name: implementing-a-blueprint
description: Write a notation resource from a blueprint, starting with a draft from @notation/codegen, or change a resource after its blueprint changes. Use when asked to implement a blueprint as a resource, or to bring a resource up to date with its blueprint.
---

The blueprints live in the blueprints repo. A blueprint is a reference: it holds the facts about the provider. The resource is notation's code and is edited by hand. The generator only writes a first draft.

## Implementing a blueprint

1. Create a git worktree from the `main` branch of the notation repository. Do the work there.
2. Run `node packages/codegen/src/cli.ts <blueprints repo>/blueprints/<id>.json`. It writes the resource module, the api module with the calls, and the service's shared module when the package lacks it. It never overwrites a file. It then typechecks the package. If the package has no runtime module, or the generator has no dialect for the package, add them first, as described in "Adding a provider".
3. Finish the draft by hand:
   - Work through each `TODO`. Check a constraint in the schema, decide what to do about each behaviour, and delete the TODO.
   - Change the error actions and messages in the api module where the default is wrong. The default treats a not-found error on a read or a delete as the resource being gone, and fails on every other error.
   - Delete the dependencies that the resource doesn't need.
   - Export the resource from the service's `index.ts`, and document it in `docs/providers/<provider>`.
4. Whenever you need a behaviour that the blueprint marks `unknown` or `assumed`, or doesn't hold, it is a gap in the blueprint. Start a subagent for each gap, following `skills/proving-a-behaviour/SKILL.md` in the blueprints repo. Record each result in the blueprint, then change the resource by hand.
5. Write unit tests, and an e2e test that deploys the resource: create, read, update and delete.
6. Report each fact you needed that the blueprint lacked.

## Adding a provider

The generator writes the same resource module for every provider. These parts depend on the provider:

- The provider package's runtime module, `src/api/operation.ts`, sends the calls. It exports `send`, `sendCreate` and the `Operation` type that the api modules use. It uses the error matching and the error actions of `@notation/resource`. The package owns the module and its tests. `packages/cloudflare/src/api/operation.ts` sends HTTP requests, and `packages/aws/src/api/operation.ts` sends SDK commands.
- The package's dialect, `src/api/dialect.ts`, describes the package to the generator as data: the encoding of a call, the type of an error code, whether the provider returns `null`, which params the runtime knows, and where the value of a response is. The type `DialectFactsOf` from `@notation/codegen/facts` lets tsc in the package check the dialect against the runtime module. The generator reads nothing else about the provider.

The generator has one encoding for each kind of `Operation` type, in `packages/codegen/src/encodings`: `http` for HTTP requests, and `aws-sdk` for AWS SDK commands. A provider whose calls fit neither needs a new encoding, and a runtime module with a matching `Operation` type.

Test a new provider with a blueprint of the provider in `packages/codegen/test`, and with a copy of its dialect in `packages/codegen/test/fixtures/dialects.ts`. Run the CLI on the blueprint, and check that the draft typechecks in the package.

## Bringing a resource up to date with its blueprint

The doc comment above the exported resource names the blueprint version that the resource follows.

1. In the blueprints repo, diff the blueprint between that version and the current one.
2. For each change, change the resource by hand, or decide that it doesn't affect the resource.
3. Update the version in the doc comment, and run the resource's tests and e2e test.
