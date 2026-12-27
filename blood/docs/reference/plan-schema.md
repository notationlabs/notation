# Plan schema

`notation plan --json` writes an object with `createdAt`, an ISO timestamp, and `nodes`, an array of deployment steps. The native CLI uses the same field names as [TypeScript](../../../docs/reference/plan-schema.md). Use the fields to inspect a proposed deployment. Deploy evaluates the app again.

## Read a node

A declared resource has an `id`, a provider `type`, a `decision`, a map of resolved `params` and a list of dependency IDs in `dependsOn`. For example, this projection of the shop plan shows just the queues.

```sh [Terminal]
CLOUDFLARE_ACCOUNT_ID=local notation plan --json > shop-plan.json
node -e 'for (const n of require("./shop-plan.json").nodes) if (n.type === "aws/sqs/Queue") console.log(n.id, n.decision, n.dependsOn)'
```

A retired instance can have the same ID as its replacement. Keep the array when examining cleanup. A map keyed only by ID will lose one of those entries.

## Decisions

| Value | Meaning |
| --- | --- |
| `create` | No completed instance. An interrupted create may still be recoverable. |
| `update` | Change the existing instance in place. |
| `replace` | A fixed parameter, explicit request or dependency requires a new instance, possibly subject to later resolution. |
| `drift-update` | Correct a remote difference on an updatable field. |
| `drift-replace` | A remote difference can require replacement. |
| `drift-recreate` | A provider read found the recorded instance missing. |
| `delete-orphan` | Delete an instance whose declaration has gone. |
| `keep-orphan` | Leave an instance in state because a provider needed for safe removal is unavailable. |
| `delete-retired` | Clean up the previous instance of a completed replacement. |
| `noop` | No change is planned. |

## Differences and unknowns

`diff` can contain `added`, `updated` and `deleted` maps. Nested objects use their keys, lists use index strings and a deletion uses `null`. The provider still receives a whole changed parameter.

A value of `{"$unknown":"after-apply"}` means the producer has not supplied the answer yet. A user config that omits an optional field is a different case. Credential references carry the issuing ID, name and version. A plan can contain sensitive plain inputs, so review it before sharing it.

## Conditional fields

| Field | Meaning |
| --- | --- |
| `instanceHash` | Eight lowercase hex characters identifying a completed instance for an explicit override |
| `replaceFields` | Reasons for replacement. A field has a `name` or `requested: true`, and a `known` flag. |
| `replaceOrder` | `create-first` or `delete-first` |
| `replacedDependency` | ID of the dependency whose replacement forced this one |
| `brokenDependents` | Declared dependents that a cascading provider deletion can leave pointing at the old instance |
| `cycle` | IDs of the other members of a dependency cycle |
| `placeholder` | The first create can omit deferred contributions. |
| `mayTakeOver` | Deploy needs to resolve a previously interrupted create. |
| `retiredAt`, `retiredIndex` | Retirement timestamp and zero-based position among old instances, oldest first |
| `rotates` | Credential names due for new values on a kept instance |

If `known` is false, the engine needs more outputs before it can confirm the replacement. A drift replacement can turn into an update once the desired values resolve. An explicit replacement still has to pass [loss protection](../cli/deploy.md#request-a-replacement).

When comparing plans from different engines, compare the decisions, parameters and dependencies for each instance. Ignore the time at which each command ran.
