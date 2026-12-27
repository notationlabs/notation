# Module boundaries

A Blood package can contain many files in one namespace. The directories `infra`, `runtime` and `shared` tell a reader where to look. The compiler uses namespaces, visibility and service requirements to decide what a function can use.

## Entry points

| Program | Starts at | Receives |
| --- | --- | --- |
| Declaration | The entry in `package.blood` | Provider layers and `notation.Infra.Program` |
| Lambda | Generated executable for a derived function | An invocation and the live layers for its services |
| Worker | Generated JavaScript module and WebAssembly | A request, RPC call or tail batch, and its bindings |
| Simulation | Generated local handler program | A call, simulated state and the local service layers |

A declaration runs during planning as well as deployment. Keep the cloud operations in the provider. Creating a queue from the declaration program would bypass both the plan and the lock.

## Shared types and services

In the shop, `namespace shop` defines `Order`, `Receipt` and `Orders`. The function in `shop.runtime` refers to `shop.Order` and names `shop.Orders` in its `needs` row. The infrastructure namespace calls `runtime.checkout.lambda()`. A second file in `shop.runtime` can declare a different handler.

Mark a declaration `pub` when the generated entry point or another namespace has to refer to it. Use the same JSON definition for the producer and consumer. Keep implementations of shared operations in layers so a local test can provide its own behaviour.

## What can cross a boundary?

- Infrastructure can pass IDs, JSON configuration, [output references](./references.md) and credentials to resources.
- A running handler receives resolved environment or binding values. It cannot ask the running declaration program for an output.
- A call across a queue or a Blood RPC boundary carries encoded values. An in-process handle cannot travel in that payload.
- A TypeScript file given to [a bundle](../authoring/bundles.md) uses the TypeScript compiler's [module rules](../../../docs/reference/module-boundaries.md).

Use [compile](../cli/compile.md) to check that the live target can provide all of the services a handler needs. An in-process test with its own layers verifies only that test's configuration.
