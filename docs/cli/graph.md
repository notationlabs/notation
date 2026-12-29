# notation graph

Read the resources that your infrastructure code declares. A tool can also keep the command running and ask the app to compute the parameters of one resource at a time.

## Read the graph

Close standard input to get only the first line of JSON.

```sh [Terminal]
pnpm exec notation graph --stage dev </dev/null
```

Use the executable directly from a script if your package manager prints a banner.

The first line contains `app`, `stage`, `state` and `resources`. Each resource has an `id`, `type`, optional group, dependency IDs and an initially empty `params` object. A state store descriptor identifies the remote store. The token stays with the state client.

A reference to another resource creates an edge even when its value is unknown. For example, the Lambda that sends to a queue depends on the queue's URL. A graph can show that dependency before the queue exists.

## Resolve parameters

For a stateful app, send a line of JSON with a resource ID and a map of known outputs. This example asks for the queue named `orders`.

```sh [Terminal]
echo '{"id":"aws:sqs-queue:orders","outputs":{}}' | pnpm exec notation graph
```

After the graph, the command writes one reply per request. Each reply holds `params` or an `error`. Supply outputs under the IDs of the resources that produced them. Leave out absent optional fields. Use `{"$unknown":"after-apply"}` for a field a pending write might change. The app can return the same marker in an unresolved parameter.

Keep the process running to evaluate mapped outputs and derived parameters with new inputs. Close the pipe when finished. The [Blood CLI](../../blood/docs/cli/graph.md) uses this protocol when it runs TypeScript declarations.

## Options

| Option | Effect |
| --- | --- |
| `--config <path>` | Load another project configuration |
| `--stage <name>` | Evaluate the graph for this stage |
| `--no-compile` | Read the last [build](./compile.md) |

Use [plan](./plan.md) to compare the graph with deployment state. Use [viz](./viz.md) for a diagram.
