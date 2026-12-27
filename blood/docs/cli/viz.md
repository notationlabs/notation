# notation viz

Print a link to a Mermaid diagram of the declarations. This is useful before the app has a deployment to inspect.

## Inspect the shop

Run the command in `blood/examples/shop`.

```sh [Terminal]
CLOUDFLARE_ACCOUNT_ID=local notation viz --stage dev
```

The command prints the URL and leaves you in the terminal. Open it to see the resources grouped by declaration.

Find the checkout function. Follow its connections to the role, policy and queue it needs. The shipping Lambda also refers to the queue through an event source mapping. This explains why a change to a queue can affect more than the function sending a message.

## Share a diagram

The link carries a compressed description of the graph, including resource IDs, types and group names. Review those names before sharing it. Opening the URL sends you to the Mermaid Live Editor.

Choose another project with `--config`. Choose a stage with `--stage` when the declaration program varies by stage. For a machine-readable graph use [`notation graph`](./graph.md). For actions and parameter changes use [`notation plan`](./plan.md).
