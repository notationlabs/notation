# notation viz

`notation viz` evaluates your declaration graph for a stage and prints a Mermaid Live Editor URL so you can inspect every resource, group, and dependency edge in a browser without deploying or calling cloud APIs. It is available for Blood and TypeScript projects using Notation Deploy.

## Usage

Run `notation viz` from your project root:

```sh [Terminal]
@pm.run("notation", "viz")
```

Pass `--stage` or `--config` to target a non-default stage or project file:

```sh [Terminal]
@pm.run("notation", "viz --stage dev")
@pm.run("notation", "viz --config app/package.blood --stage prod")
```

The command prints only the `https://mermaid.live/view#pako:...` URL to standard output. It does not print raw Mermaid source or open a browser automatically.

## Options

| Option | Behavior |
| :--- | :--- |
| `--config <path>` | Load a specific `package.blood` or TypeScript config file |
| `--stage <name>` | Evaluate declarations for the named stage |

If neither `--stage` nor `default_stage` is set, `viz` exits with an error.

## Diagram output

`notation viz` generates a top-down Mermaid flowchart (`flowchart TD`), compresses it with zlib deflate, and encodes it into the URL fragment:

- **Subgraphs** – Each resource group becomes a nested Mermaid `subgraph`, while ungrouped resources appear at the top level.
- **Dependency edges** – Arrows (`A --> B`) point from each dependent resource to its dependency.
- **Escaped labels** – Special characters (`#`, `"`, `` ` ``, `<`, `>`) in resource kinds and IDs are escaped for Mermaid rendering.

## Example

An orders stack connecting a dead-letter queue, an orders queue, and an API Gateway stage renders with groups as subgraphs and edges following dependencies:

```mermaid [Infrastructure graph]
flowchart TD
  subgraph g0["aws/sqs/queue orders-dlq"]
    r0("aws/sqs/Queue sqs-queue:orders-dlq")
  end
  subgraph g1["aws/sqs/queue orders"]
    r1("aws/sqs/Queue sqs-queue:orders")
  end
  subgraph g2["API Gateway orders-api"]
    r2("aws/apiGateway/Api api:orders-api")
    r3("aws/apiGateway/Stage api:orders-api:stage")
  end
  r1 --> r0
  r3 --> r2
```

## Evaluation behavior

| Step | Behavior |
| :--- | :--- |
| Declaration build | Compiles declarations to `.notation/inspect.bin` without overwriting `infra.bin` |
| Runtime handlers | Skips building Lambda and Worker artifacts |
| Stateless apps | Evaluates the graph normally |
| State and cloud calls | Skips state access, drift detection, and provider API calls |

## Sharing note

The generated URL contains the compressed graph, including resource IDs, types, and group names. Review those names before sharing the link. Opening the URL sends the diagram data to the Mermaid Live Editor.

For machine-readable JSON output, use [`notation graph`](./graph.md). For planned actions and parameter diffs, use [`notation plan`](./plan.md).
