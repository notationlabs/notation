# Contributions

A function can receive inputs from the code that declared it and from the services it needs. The engine keeps the original parts long enough to resolve references and to defer an input when a cycle requires it.

## Collect the inputs

In `blood/packages/notation/infra.blood`, `contribute_to` finds the target and field. A plain field can accept compatible additions. Conflicting values identify the path in the diagnostic. A collected field keeps the configured base separately.

| Placement | Stored as |
| --- | --- |
| `.Config` | An extension to the original base |
| `.Separate` | An independent contribution |
| `.Together` | Part of one group that must be included or left out as a unit |

Built-in collectors include Lambda environment variables, IAM policy documents, Worker bindings and tail consumers, Durable Object transfer sources and KV JSON values. Installed classes receive the original parts for their own collect operations.

## Make ordering reproducible

`arrange` keeps the base first and orders whole contributions by a canonical representation. `canonical_input` sorts object keys and uses the identity of a reference when comparing inputs. It preserves the order inside a single contribution. This matches the TypeScript convention, so a function using two queue services can keep its policy on an engine switch.

## Resolve before comparing

Two inputs can point at the same field through different output references. The comparison has to wait for the values. Concatenating every list would also change the meaning of a JSON value or a variable. The merge rules distinguish those fields from lists such as policy statements.

The [cycle planner](./planner.md) can exclude an input from the first pass without discarding the original. The second pass evaluates the full set. When adding a collector, check the base, duplicate input, conflicting input, opposite declaration order and a reference supplied by a peer in a cycle.
