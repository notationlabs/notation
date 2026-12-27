# Credentials in the engine

A source can load a secret again. A provider may return another kind of credential only once, when it creates or rotates it. Both use versioned markers in resource records.

## Source session

`credentials.blood` opens a session for the command. The TypeScript graph can serve source requests directly. With native declarations, the CLI can instead use the installed source client. `serve-sources.ts` validates the source, reads its revision and supplies a loader for that execution.

A plan may read revision metadata without registering a loader. A write obtains the value using a marker for a source, credential name and version. A missing or outdated marker cannot identify a different version's value.

## Rotation

`tokens.blood` compares the desired marker with the previous value at the **same path**, including array positions. A consumer added after the original issuance can require a rotation. Planning must show the resulting pending version to all consumers, even ones that occur earlier in declaration order.

A later drift read can also reveal a need to rotate. `refresh_consumers` revisits earlier consumers if the old value was revoked. This matters even when the operation that requested the new value subsequently fails.

## At the provider boundary

`for_write` builds the copy a native provider can send. A Worker can inherit an unchanged secret from an earlier version. Lambda replaces its entire environment, so the provider reads the current map to preserve unchanged credential entries. A missing key remains visible as drift.

Reads and errors are also paths into state and event logs. A Lambda read retains credential markers for present keys and withholds undeclared values. `scrub_fault` removes values echoed in cloud errors before reporting the failure. When testing changes, use a synthetic credential and inspect the plan, command streams and database after a create, an unrelated update, a rotation and a missing-key repair.
