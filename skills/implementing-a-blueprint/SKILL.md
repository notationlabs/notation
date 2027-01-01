---
name: implementing-a-blueprint
description: Implement a notation resource from an installed blueprint or update it when the blueprint changes.
---

## Choose the checks

Use the issue's Checking level. Record it in lowercase in the decisions, or write `// Checking level: standard` with the chosen level atop a hand-written module. Keep the existing level on an update unless changing it is part of the issue.

| Level              | When                               | Checks                                                                                                                                                                        |
| ------------------ | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core               | Stores user data or serves traffic | Shared live test, unit tests of notation logic and full review                                                                                                                |
| Standard (default) | Ordinary resources                 | Shared live test and short review of decisions, safety and results. Unit tests only for custom logic                                                                          |
| Untested           | Niche or paid products             | Typecheck only. Set `untested: true` in resource metadata and write **Untested** on the same line as the class name in the service docs. Explain that replacement is disabled |

At every level, use `pok show <id> --facts` and the installed client types. Trust verified and tested facts. Treat assumed, unverified or conflicting behavior as missing. Do not probe the provider, measure lag, or repeat blueprint tests such as refused values. Choose a safe restriction and report the blueprint ID, version, call, gap and consequence. Only investigate beyond the blueprint if the answer determines whether user data could be deleted. If uncertain, refuse the destructive operation.

## Implement a resource

For plain CRUD, put `<module>.resource.json` next to the target module in `packages/<provider>/src/resources/<service>/`. Follow [FlagshipApp](../../packages/cloudflare/src/resources/flagship/flagship-app.resource.json) and the [decision fields](../../packages/codegen/README.md). Keep the decisions language independent.

1. For Core and Standard, export `example(prefix)` from `test/resources/<module>.example.ts` with `config` and `changed`. Prefer an in-place update. Declare prerequisites inside the example with notation resources and use their output refs or return `dependencies`. Prefix every name. Include `drift` if safe. Set `recreate: false` if an external delete is unsafe.
2. Run `node packages/codegen/src/cli.ts generate <module.resource.json>`. Commit the decisions, generated module, example and generated live test together. If the generator [supports it in Blood](../../packages/codegen/README.md#blood-resources), set `"blood": true` and commit the generated Blood files too. For Untested omit both test files. Add missing service clients and export the resource through the service and provider indexes.
3. Only for hand-written resources, read [the implementation notes](hand-written.md). To leave generation, remove the decisions and generated headers and record the level.
4. Document the resource, its loss, limitations and token permissions on its service page. Add a changeset, and say in it which resources have a Blood version. The docs navigation finds a new service page by itself. Then update the shared files below, and no others. Keep their entries in alphabetical order, so that parallel changes rarely conflict. Other docs state rules instead of listing every class, so don't add the resource there.

   | File                                          | Change                                                               |
   | :-------------------------------------------- | :------------------------------------------------------------------- |
   | `packages/<provider>/src/resources/index.ts`  | Export a new service                                                 |
   | `docs/providers/<provider>/overview.md`       | Its row in the table of resource namespaces                          |
   | `blood/docs/providers/<provider>/overview.md` | Its row, if it has a Blood version                                   |
   | `docs/internals/<provider>-internals.md`      | Only for a hand-written resource whose behavior needs an explanation |

5. Run the selected checks. A hand-written resource adds its blueprint to the generator's tests, so also run `pnpm exec vitest run packages/codegen/test/installed.test.ts -u` for it and check the diff. If the blueprint is refused or its draft has type errors, add it to the lists in that test. When ready, run the affected Core or Standard live test once and check that it passed. Missing credentials can skip it. The hub checks independently.

## Included and optional AWS services

`@notation/aws` installs the blueprint packages of the main services. All other services are optional, and users install the package themselves. A new service is optional unless the issue says that it is included. `packages/aws/package.json` shows the kind. The package of an included service is in `dependencies`, and that of an optional one in `peerDependencies`. The generator reads it there and writes the matching code.

For an optional service:

- Export the resource only from `packages/aws/src/resources/<service>/index.ts`, and create this file if it is missing. Don't add the service to `resources/index.ts` or to the tables in `overview.md`. Its page names the package to install and the import path, as [CodeDeploy](../../docs/providers/aws/codedeploy.md) does.
- In a hand-written module, set `provider` to `@notation/aws/resources/<service>`. Import only types from the blueprint package. Load its values with `optionalPackage`, as the [generated deployment configuration](../../packages/aws/src/resources/codedeploy/code-deploy-deployment-config.ts) does.
- Don't change `package.json`, the lockfile or `client.ts`. If the generator says that the service is missing, report it instead of adding it in a resource job.

To prepare a batch of optional services before the resource jobs start, run this and commit the result:

```sh
pnpm exec pok aws add ecr kms route53
```

Use the names of the blueprint packages without `@notation/blueprints-aws-`. The command adds the packages to `package.json` and the lockfile, and writes the `client.ts` of each service. The exports and the build find a service by its directory.

To update the blueprint package of an optional service, set the same version range in `peerDependencies` and `devDependencies`.

To add an included service on purpose, add its package to `dependencies`, its client to `utils/aws-clients.ts` and its namespace to `resources/index.ts`.

## Implement several blueprints together

An issue can list many blueprints of a service. Read their facts together, write all decisions, then generate and check them together. Put them on one service page, with a short section for each. If the generator refuses a blueprint, or it can't be done safely, leave it out. Finish the rest, and name what you left out with the reason in the summary.

## Resolve a conflict with the default branch

When only the default branch moved, other jobs can't merge until you finish, so do just this:

1. Keep both sides of each list, and generate the generated files again.
2. Run `node packages/codegen/src/cli.ts check` and the typecheck of the package, then commit.

Don't run vitest, a live test or Blood's checks, also not when Blood files conflict. Before the merge, GitHub checks the types in both languages and the generated files. The whole suite runs on the default branch afterwards.

## Protect data and live resources

- Never adopt someone else's resource. Deploy takes over what `find` returns or what triggers `ResourceAlreadyExistsError`. Refuse conflicts before an overwrite. Map unknown create outcomes with the provider's error mappers.
- Name the loss in `deletes`. Use `rejectReplace` for forbidden field changes and `rejectChange` for loss protection. Exclude immutable non-key inputs from reads when drift could cause destructive replacement.
- Test accounts may also run production. Change and delete only what you create. Use `ne2e-` names, retain IDs, clean up by ID and check for leftovers. Never run billed or `cost` tests. Never publish credentials, account IDs or unrelated names. Pass these rules to any agent that calls a provider.

## Update a service

Use `pok outdated <service>` for the changed facts. Check only the affected calls, fields, errors and assumptions. Regenerate from the decisions or edit the hand-written module. When behavior and docs still match, advance just the followed version and explain why. Skip tests and substantive review for that module. Check affected modules at their level. Do not add unrelated features.
