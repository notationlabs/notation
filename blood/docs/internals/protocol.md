# Events and graph messages

Two JSON streams are useful to tools. A deployment emits events about work in progress. A graph process answers questions about the app. Read them separately and reserve standard output for the selected format.

## Deployment events

`blood/packages/cli/progress.blood` defines `Event`. Wire fields use camel case. The native event carries `version: 1`, `level` and `event`. Optional fields depend on the event.

| Event | Fields to examine |
| --- | --- |
| `reconciler.deploy.decision` | `resourceId`, `resourceType`, `decision`, `diff` and replacement details |
| `reconciler.operation.lifecycle` | `operation`, `status`, resource identity and an error message on failure |
| `reconciler.provider.load-failed` | Provider package and error |
| `reconciler.read.invalid-value` | Field name and validation issues |
| `reconciler.source.warning` | Credential source and message |

A decision precedes the result of a write. Treat a stream that ends without a successful process exit as incomplete. Concurrent operations can interleave even though the CLI serializes writes to the stream. Correlate by resource ID and operation.

`notation plan --json` has a different shape. It writes one [plan object](../reference/plan-schema.md).

## Graph protocol

`graph.blood` writes the app and stage, the public state location and resource descriptors. A descriptor includes `dependsOn`, `fixedDependencies` and `stateTarget`. Its initial `params` is empty. The message leaves the state token source inside the application.

The process then reads one request per line. Send a resource ID and the outputs known so far.

```json [Parameter request]
{"id":"sqs-queue:orders","outputs":{}}
```

An evaluation can add recorded outputs, excluded contributions and placeholders. Apply requires resolved values. A check request validates a parameter map. A file write request must carry the expected hash, so the host can reject output that no longer matches the planned build.

Read the [graph command](../cli/graph.md) for a shell example. The TypeScript counterpart is `packages/core/src/orchestrator/serve-graph.ts`.
