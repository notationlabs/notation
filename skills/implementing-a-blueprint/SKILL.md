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

1. For Core and Standard, export `example(prefix)` from `test/resources/<module>.example.ts` with `config` and `changed` for an in-place update. Use the prefix in every name. Include a third config as `drift` if safe. Set `recreate: false` if an external delete is unsafe.
2. Run `node packages/codegen/src/cli.ts generate <module.resource.json>`. Commit the decisions, generated module, example and generated live test together. For Untested omit both test files. Add missing service clients and export the resource through the service and provider indexes.
3. For custom logic, use `node packages/codegen/src/cli.ts <installed-blueprint.json>` for a draft or write by hand. Resolve every TODO. To leave generation, remove the decisions and generated headers, record the level and maintain the code by hand. Use `testLifecycle` from `packages/core/test/resource-lifecycle.ts` for the live example.
4. Document the resource, loss and limitations on its service page and in the provider lists. Update navigation, recovery docs, required test permissions and the changeset as applicable. Run only the selected checks. The factory hub runs the live test. Outside the factory verify that it passed, since missing credentials can skip it.

## Protect data and live resources

- Never adopt someone else's resource. Deploy takes over what `find` returns or what triggers `ResourceAlreadyExistsError`. Refuse conflicts before an overwrite. Map unknown create outcomes with the provider's error mappers.
- Name the loss in `deletes`. Use `rejectReplace` for forbidden field changes and `rejectChange` for loss protection. Exclude immutable non-key inputs from reads when drift could cause destructive replacement.
- Test accounts may also run production. Change and delete only what you create. Use `ne2e-` names, retain IDs, clean up by ID and check for leftovers. Never run billed or `cost` tests. Never publish credentials, account IDs or unrelated names. Pass these rules to any agent that calls a provider.

## Update a service

Use `pok outdated <service>` for the changed facts. Check only the affected calls, fields, errors and assumptions. Regenerate from the decisions or edit the hand-written module. When behavior and docs still match, advance just the followed version and explain why. Skip tests and substantive review for that module. Check affected modules at their level. Do not add unrelated features.
