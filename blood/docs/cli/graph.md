# notation graph

`notation graph` prints the declared resource graph as JSON and keeps standard input open to answer line-delimited requests about resource parameters. Notation Deploy uses this protocol so external tools and engines can reuse an app's parameter logic without reimplementing it.

## Usage

Close standard input to print only the graph line and exit:

```sh [Terminal]
@pm.run("notation", "graph --stage dev </dev/null")
```

For scripting where a package manager prints a banner, call the project's native binary directly or redirect standard error separately.

## Options

| Option | Behavior |
| :--- | :--- |
| `--config <path>` | Load a specific `package.blood` or TypeScript config file |
| `--stage <name>` | Evaluate declarations for the named stage |
| `--no-compile` | Reuse the last `.notation/build/infra.bin` build |

If neither `--stage` nor `default_stage` is set, `graph` exits with an error. `graph` accepts no output-mode flags (`--json` or `--pretty`) because it always speaks JSON lines on standard output.

## Initial graph message

The first line printed to standard output is a JSON object describing the app and its declared resources:

| Field | Description |
| :--- | :--- |
| `app` | Application name |
| `stage` | Evaluated stage name |
| `state` | Shared state name and URL without the token |
| `stateless` | Present and `true` for stateless apps |
| `resources` | Array of declared resource nodes |

Each resource entry in `resources` contains the following fields:

| Field | Description |
| :--- | :--- |
| `id` | Unique resource ID |
| `type` | Resource kind string |
| `group` | Optional group ancestry object |
| `params` | Initially empty object |
| `dependsOn` | IDs of all declared dependencies |
| `fixedDependencies` | IDs of fixed dependency edges |
| `stateTarget` | Whether the resource has recorded outputs |

For stateless apps, `notation graph` prints this first line and exits immediately without reading standard input.

## Querying parameters

For a stateful app, keep standard input open and send one JSON request per line. After compiling once, reuse the build and query a queue resource:

```sh [Terminal]
echo '{"id":"sqs-queue:orders","outputs":{}}' | @pm.run("notation", "graph --no-compile")
```

Each request and reply occupies a single line, bounded to 128 MiB per input line:

| Request field | Behavior |
| :--- | :--- |
| `outputs` | Computes and validates `params` from known dependency outputs |
| `evaluation` | Controls evaluation flags such as `apply` and placeholders |
| `check` | Validates caller-supplied parameters against resource rules |
| `write` | Writes a generated build output matching the supplied hash |

Supply known outputs keyed by each producing resource's ID and omit resources that have no outputs yet. For an existing resource, omit absent optional fields and mark pending fields with `{"$unknown":"after-apply"}`. Replies can contain the same marker in unresolved parameters.

When `evaluation.apply` is `true`, unresolved values fail the request and the reply includes `config` alongside `params`. An invalid request returns a single `{"error":"..."}` line and keeps the process open for subsequent requests with fresh outputs. Close standard input to finish.

## TypeScript projects

Select a TypeScript config explicitly when both project files sit in the same directory:

```sh [Terminal]
@pm.run("notation", "graph --config notation.config.ts --stage dev </dev/null")
```

For TypeScript configs, `notation graph` forwards the request to `@notation/cli` so mapped outputs and provider-specific parameter logic stay inside the process that loaded the app. See the [TypeScript graph reference](../../../docs/cli/graph.md) for details on the TypeScript side of the protocol.
