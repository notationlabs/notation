# Generate a resource

Use the installed blueprint for the calls, request and response mappings, keys, types, errors and update rules. Record notation's decisions in JSON. A writer for another SDK can use these same inputs.

The [Flagship app](../cloudflare/src/resources/flagship/flagship-app.resource.json) uses the module name `flagship-app`. Its [example](../cloudflare/test/resources/flagship-app.example.ts) supplies configs for the shared live test. From the repository root, run

```sh
node packages/codegen/src/cli.ts generate packages/cloudflare/src/resources/flagship/flagship-app.resource.json
node packages/codegen/src/cli.ts check
```

`generate` formats and writes the module and live test registration, then typechecks the package unless only the blueprint version changed. `check` compares each generated file with the expected output without writing. Pass it a decisions file to check just that resource.

## Decisions

Put `<module>.resource.json` in `packages/<provider>/src/resources/<service>/`. Use the blueprint ID's service and the kebab-case class name. The [schema](src/decisions.ts) rejects unknown keys. Use JSON values throughout.

| Key                                | Meaning                                                                                                                    |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `blueprint`                        | Required installed ID, such as `cloudflare/flagship/app`                                                                   |
| `deletes`                          | Required. Name the data lost on delete, or use `false` for no loss                                                         |
| `level`                            | `standard` by default, `core` or `untested`. Untested disables replacement and has no live test                            |
| `name`                             | Class name, by default the service and blueprint name together                                                             |
| `outputs`                          | Additional top-level output fields to expose by blueprint name. Keys are automatic                                         |
| `rejectReplacement`                | Loss protection message. By default protect replacements when `deletes` names data                                         |
| `deletionRefused`                  | Advice to append when the provider refuses deletion                                                                        |
| `readLagsCreate`, `readLagSeconds` | Override the blueprint's create and update lag for the direct read. Flagship's reported delay applies only to listing apps |
| `fields`                           | Decisions by top-level blueprint field name, as below                                                                      |

A field can specify its public `name`, a string `pattern` as a regular expression without delimiters, or a `rejectReplace` message for a forbidden change to a fixed field. Cloudflare's `account_id` comes from the configured account and cannot change. Use `external: true` only for references the caller supplies directly, including references inside an object.

For optional inputs, `default` describes the read when unset. Use `null` for a nullable field that reads back as null. Set `clear` to the value to send on removal, or `clearByOmission: true` if omission clears the field. Codegen uses the blueprint's `readWhenNeverSet.value` and applicable `clearRequest.value` when recorded. Without a known way to clear a mutable optional field, generation fails.

## When to write by hand

Use generation for single-call CRUD with a direct read by key, known not-found errors and a create that refuses conflicts or makes a separate instance. Generated resources never use `find` and never treat a conflict as permission to adopt. Reads skip fixed non-key inputs to avoid replacing on drift. Check the facts for constraints and behavior that require more logic.

For a custom resource, `node packages/codegen/src/cli.ts <installed-blueprint.json>` writes a draft if the module does not exist. To take over a generated module, remove its JSON and generated headers from the module and live test. Record the checking level in the module. The generator refuses to overwrite a hand-written file.
