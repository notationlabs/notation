# notation graph

Read the declared resources without applying a plan. The graph protocol lets another program use the app's parameter logic without reproducing it.

## Read the first line

The command keeps reading from standard input after it prints the graph. Close the input to print the graph and exit.

```sh [Terminal]
CLOUDFLARE_ACCOUNT_ID=local notation graph </dev/null
```

The first line has the app name, stage, state location and resources. It omits the state token. A resource has an ID, a type, its group, its dependency IDs and an initially empty `params` object. `stateTarget` identifies a target for [recorded outputs](../core/outputs-and-contributions.md).

## Ask the app for parameters

After building the shop, reuse the build and send a question about its queue.

```sh [Terminal]
echo '{"id":"sqs-queue:orders","outputs":{}}' | CLOUDFLARE_ACCOUNT_ID=local notation graph --no-compile
```

The first line is still the graph. The next line holds the queue's parameters or an error. Supply known outputs under each producing resource's ID. Omit a resource that has no outputs yet. For an existing resource, leave out an absent optional field and mark a pending field with `{"$unknown":"after-apply"}`. An unresolved parameter in the reply can contain the same marker.

Each request and reply occupies one line. Keep the process open to evaluate more inputs. Close the pipe to finish. A stateless graph has no deployment records to query.

## Use a TypeScript project

Select the configuration explicitly when both projects occupy the same directory.

```sh [Terminal]
notation graph --config notation.config.ts --stage dev </dev/null
```

The [TypeScript implementation](../../../docs/cli/graph.md) keeps mapped outputs and provider-specific parameter logic in the process that loaded the app. The protocol lets the native engine ask for values as dependencies finish.
