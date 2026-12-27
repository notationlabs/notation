# Resource graph

In `blood/packages/notation/infra.blood`, `Infra.Program` collects declarations before it connects them. A service can therefore be declared after the function that needs it. The result is a `notation.Manifest`.

## Connect a service

Take `shop.Orders`. The queue declaration supplies an offer for Lambda functions. Checkout lists the service in its `needs` row. Once the app has finished declaring resources, `connect` matches the need to the offer and applies its contributions. The URL goes to the function and the permission goes to its role policy.

The manifest records the resources and functions separately. A Lambda contributes several resources to one group. An object and its host can contribute several handlers to one deployable Worker. Counting handlers therefore gives a different answer from counting resource records.

## Recover dependencies

`add_dependencies` collects references from the parameters and inputs, combines them with explicit dependencies and sorts the result. A reference to the resource's own generated name can be filled locally. A [state reference](./references.md) reads the initial snapshot. Neither needs the resource to run before itself.

The graph also retains fixed dependencies. These edges remain when the [cycle planner](./planner.md) removes a contribution from the first pass. Export analysis can add links after a build, so `relink` preserves the distinction.

## Inspect a graph

```sh [Terminal]
CLOUDFLARE_ACCOUNT_ID=local notation graph </dev/null > graph.json
node -e 'const g=require("./graph.json"); console.log(g.resources.find(r=>r.id==="lambda:checkout"))'
```

Run this in the shop with the target toolchains installed. The first graph message contains dependency metadata. Use [a parameter request](../cli/graph.md) for a specific node's values.
