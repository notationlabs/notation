# Validation

A parameter can be well typed at the call site and still be invalid for a provider. The engine checks values when it has enough information to do so.

## During declaration

A derive can reject a signature before any program runs. A provider declaration can call `notation.Infra.refuse` for a bad option combination. At the end of the declaration, `connect` checks duplicate IDs, service connections, missing output targets and combinations such as a stateful app using a stateless writer.

A useful error identifies both the resource and the field. A message that prints the full input could expose credentials or application data.

## After resolving outputs

An app can attach a check with `notation.Infra.check(id, field, validate)`. The manifest carries the names of the parameters to check. The function itself stays in the declaring program.

`check_inputs` in `blood/packages/cli/check.blood` skips a value that still contains an unknown or a placeholder for its own physical name. For a concrete value, `ask_check` starts the declaration executable with `NOTATION_CHECK=1` and the stage. The child reads the resource ID, parameter name and value from standard input. It returns a `CheckResult`. An empty problem means success.

A TypeScript front end can run its schema checks in its existing process. Both paths can validate the final configuration using the types available to the app.

## During a provider read

The provider can report a missing resource, an operation still settling or an observation that differs from the desired parameters. A malformed response does not establish that a resource is missing. Preserve the known key of a resource that was created before a later check failed. That lets [recovery](./recovery.md) read it again without creating a duplicate.
