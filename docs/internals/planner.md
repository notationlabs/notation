# Planner

The planner simulates a deployment against persisted state without executing provider mutations. `createPlan` (`packages/reconciler/src/planner.ts`) shares validation, ordering, diffing, drift, cascade, and provider-loading helpers with the pre-flight phase of `deploy`.

## Dependency Validation

Before planning or deploying, `assertDependenciesPresent` (`packages/reconciler/src/dependency-graph.ts`) checks that every dependency is either in the graph or already resolved. Without this check, topological ordering ignores edges to absent IDs and dependents would read missing outputs.

### Dependency Sources

A resource collects dependencies from four sources in `resource.getDependencies()`:

| Source | Description |
| :--- | :--- |
| Explicit declarations | Resources passed in `dependencies` during construction |
| Imperative edges | Resources added via `dependOn` |
| Output references | `OutputRef` targets in config or contributions |
| Function contributions | Deprecated `contribute` dependencies passed via `deps` |

Output references exclude `StateRef` (`~state`) and `OwnPhysicalName` (`~physicalName`) self-references.

### Validation Rules

`assertDependenciesPresent` inspects every resource's `getDependencies()` set and fails unless `present.has(dependency)` or `dependency.output != null`:

| Case | Behaviour |
| :--- | :--- |
| Empty optional slots | Adds no edge and passes |
| External dependencies | Passes when `dependency.output != null` |
| Destroy workflow | Skips `assertDependenciesPresent` so broken code cannot block teardown |

## Topological Ordering

The reconciler orders resources in waves so dependencies converge first. Mutual dependencies stay grouped as a single unit.

### Depth Levels

`buildDepthLevels` (`packages/reconciler/src/dependency-graph.ts`) runs Kahn's algorithm with deterministic tie-breaking:

| Behaviour | Description |
| :--- | :--- |
| Duplicate IDs | Throws `Duplicate resource id: <id>` when two items share an ID |
| External edges | Ignores dependency IDs absent from `items` |
| Ready waves | Sorts each wave by original `itemOrder` index to keep declaration order |
| Cycles | Returns `{ levels, unordered }` with cycle members and transitive dependents |

`unordered` preserves input order.

### Strongly Connected Components

`findStronglyConnected` (`packages/reconciler/src/cycles.ts`) runs an iterative (non-recursive) Tarjan SCC search over `items` and `edgesOf`, sorting each component back into input order. `orderDeployUnits` (`packages/reconciler/src/cycles.ts`) uses those components to build `DeployUnit[]`:

- **Component graph** – Sorts SCCs by each first member's input position and orders component indices with `buildDepthLevels`.
- **Loop detection** – `isLoop(members, edgesOf)` returns `true` when `members.length > 1` or when `edgesOf(members[0]).includes(members[0])`.
- **Acyclic units** – Single-node components without self-loops become `{ members, placeholders: [] }`.

### Cycle Placeholder Selection

When `isLoop` is true, `resolveCycle` greedily breaks loops until no strongly connected loop remains:

```ts [packages/reconciler/src/cycles.ts]
const edgesOf = (resource: BaseResource) =>
  (placeholders.has(resource)
    ? resource.getFixedDependencies()
    : resource.getDependencies()
  ).filter((dependency) => inCycle.has(dependency));
```

Each iteration recomputes `findStronglyConnected(members, edgesOf)`. It picks the first non-placeholder member in input order of each remaining loop whose `placeholderBlocker` returns `undefined`.

`placeholderParamsBlocker` (`packages/reconciler/src/cycles.ts`) enforces three requirements on a placeholder candidate:

| Requirement | Description |
| :--- | :--- |
| Contribution-only loop edges | At least one loop dependency comes strictly from contributions |
| Updatable resource class | `resource.update` exists so a second pass can apply omitted contributions |
| Optional non-replacing params | Contributed peer params are optional and do not force replacement |

Specifically, every param in `resource.getContributedParams({ from: peers })` must not have `presence === "required"` and must not satisfy `forcesReplacement(item)`. If no loop member qualifies, `resolveCycle` throws `ResourceCycleError` (`packages/reconciler/src/cycles.ts`) with each candidate's blocker reason. Once all loops break, `resolveCycle` returns `{ members: ordered, placeholders }` with placeholders ordered before dependents.

## Plan Simulation

`createPlan` walks `orderDeployUnits(resources)` and builds `PlanNode[]` using the same decision rules as [Durable Execution](./durable-execution.md). Before walking units, it runs four setup steps:

| Step | Description |
| :--- | :--- |
| Dependency check | Calls `assertDependenciesPresent` |
| Override check | Runs `assertOverrides` when `overrides` is supplied |
| Identifier resolution | Computes `identified` overrides via `withStateIdentifiers` |
| State reference snapshot | Reads `~state` targets via `readRecordedOutputs` |

Running `assertOverrides` requires `deploymentId`.

### Parameter Resolution

For a cycle unit, `loadUnit` first runs `loadOutput` on every member so later members' state outputs are available to earlier ones. `planKnownParams` (`packages/reconciler/src/planner.ts`) then prepares inputs for each resource:

1. **Hidden credential check** – `assertNoHiddenCredential` rejects any `CredentialRef` targeting a `hidden` param. State omits hidden fields, which would trigger rotation on every deploy.
2. **Type verification** – `loadOutput` calls `assertSameType`, throwing `ResourceTypeChangedError` if `stateNode.type !== resource.type`. For non-`"creating"` records, it also calls `setRecordedOutput`. If the record has `needsRead`, the outputs that deploy has not read are `UNKNOWN_AFTER_APPLY` (see [Recovery](./recovery.md#unfinished-reads)).
3. **Partial parameter evaluation** – `resource.planParams({ recordedOutputs })` resolves known refs and leaves pending outputs as `UNKNOWN_AFTER_APPLY`.
4. **Physical name overlay** – `assertNamesNotSupplied` rejects `physicalName` fields set by config or `deriveParams`. `fillPhysicalNames` applies `unknownNames(resource)` overridden by `recordedNames(names, stateNode)` (including `"creating"` records).
5. **Validation** – `validateParams(resource, params, "plan")` checks all known values before deciding actions.

### Action Decisions

`decideAction` (`packages/reconciler/src/plan.ts`) determines the initial `ResourceAction`:

| Action | Condition |
| :--- | :--- |
| `create` | No state record exists or `isCreatingRecord(stateNode)` is true |
| `replace` | `diffParams` produces `replaceFields` or `replaceOverride` is set |
| `update` | `patch` is non-empty and `replaceFields` is empty |
| `noop` | Both `patch` and `replaceFields` are empty |

When `isCreatingRecord(stateNode)` is true, `PlanNode.mayTakeOver` is set to `true`. If the class can look up the resource (`canRecoverCreate`), `createPlan` calls `decideRecovery` in place of `decideAction`. Deploy takes over the resource that the unfinished create made, and then replaces it if a param that forces a replace has changed since. So `decideRecovery` compares the params in the record with the new ones. If such a param differs, the node is a `replace`, and each `ReplaceField` has `known: false`, as the earlier create may have made nothing. Plan makes no lookup, and does not run `rejectChange` for this replace. It also shows no cascade, because deploy deletes no other records for a replace after a takeover, and fails it if one of them blocks the delete.

`diffParams` runs with `{ canUpdate: Boolean(resource.update) }`, and `replaceOverride` appends `{ requested: true, known: true }` to `replaceFields`.

Before returning, `decideAction` runs `assertReplaceAllowed` on known `replaceFields` with `rejectReplace`. Running this before `rejectChange` preserves param-level error messages. It then runs `assertChangeAllowed` unless `replaceOverride?.overrideLossProtection` is `true`.

Credential sources run `planSource` instead. If `containsUnknownAfterApply(params)` is true, `planSource` clears output to `null` and returns `create` (no record) or `update` (existing record). Otherwise it runs `readAndDecideSource`.

### Outputs After An Update

The provider can change the outputs of a resource in an update. Another resource can take such an output in a param that forces a replace. So after planning an `update` or `drift-update`, `planResource` sets the outputs of the resource with `outputsAfterUpdate`:

| Output | Planned value |
| :--- | :--- |
| Param or computed output that only a replace can change (`onlyReplaceChanges`) | The recorded value, or the value that the drift read found |
| Credential | The recorded marker |
| Any other param of a resource with no `read` | The planned param |
| Any other output | Unknown |

The output of a param is the value that the read after the update returns. A provider can return another value than the one that was sent, such as the same name in capitals. So plan does not use the planned param as the output, unless the resource has no `read`.

A resource that takes an unknown output in a param that forces a replace is planned as `replace`, and its `ReplaceField` has `known: false`. `notation plan` prints this as "unknown, may force replacement". The outputs of that resource are then unknown too, so the plan also shows the replaces that can follow from it. Deploy makes the replace only if the value really changes.

To keep such a replace out of the plan, the schema must say that the output is `immutable`. This is only correct if no update changes the output. Deploy checks it after each update.

**Plan does not refuse a replace that is only possible because of an update.** `renewed` has the IDs of the resources that deploy creates or replaces, unless an unknown value turns out to be the recorded one. A resource is in it when it is created, when a known value or `--replace` replaces it, or when its replace is only possible and one of its dependencies is in `renewed`. For a replace that is not in `renewed`, plan leaves these checks to deploy, which has the real values:

- `rejectChange` of the resource, and of the records that deploy deletes first for the replace.
- The order of the deletes (`unorderable`).
- Credentials that deploy cannot get for the new instance, and `--credential` values for a resource that is replaced.

So such a deploy can still fail at that resource, after it has changed others.

### Drift Detection

When `decideAction` returns `noop`, `createPlan` runs `applyDriftDetection` (`packages/reconciler/src/operations/operation.read.ts`). Drift detection is enabled by default unless `driftDetection === false` or `!resource.read`.

If the read throws `ResourceNotFoundError`, `readDriftOperation` returns `{ kind: "absent" }` and `decideDriftAction` (`packages/reconciler/src/plan.ts`) returns `drift-recreate`. Otherwise, `decideDriftAction` intersects fields with `pick(values, other)` before calling `diffParams`:

```ts [packages/reconciler/src/plan.ts]
function pick(
  values: Record<string, unknown>,
  other: Record<string, unknown>,
): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && other[key] !== undefined) picked[key] = value;
  }
  return picked;
}
```

Intersecting with `pick` prevents false drift when `read` omits a param or returns provider defaults for unset fields.

**Drift follows `rejectReplace`.** If drift in a param would replace the resource, and the param has a `rejectReplace`, plan and deploy fail with its message. A requested `--replace` skips the drift read, so it still replaces the resource.

**A resource that is gone gets new outputs.** The planner also uses `outputsAfterRecreate` for a record with `pendingDelete` because even its provider-assigned key may change. Deploy creates it again with its recorded names, after a `drift-recreate`. `outputsAfterRecreate` keeps only the params that a replace alone changes, and every param of a type with no `read`. Each other output, and the version of each credential, is unknown. The resource is also in `renewed`, so plan treats a replace of a dependent that takes such an output as certain.

**A cycle's placeholder is read before an update too.** Deploy's first node reads a placeholder for drift whatever it decides, as the other members refer to it. If the read finds the placeholder gone, or with drift that only a replace can repair, deploy creates it again before any update. So plan reads a placeholder that it would update, and shows that `drift-recreate` or `drift-replace`, with the differences of both. Other drift of a placeholder shows like that of any resource with an update (see below).

**Plan and deploy read a resource before an update.** An update sends the values in code, so it sets back params that someone changed outside deploy. `withUndoneDrift` adds them to the update, with the live values, and returns a `drift-update`:

| Param | Result |
| :--- | :--- |
| Changed in code only | Shown with the recorded value |
| Changed outside only | Shown with the live value, and set back |
| Changed in code and outside | Shown with the live value |
| In `pendingUpdate`, so an unfinished update may have changed it | Shown as by the plain update |
| Only a replace can change it | Left to the next deploy, because the update does not touch it |

The read uses the recorded params, not the new ones. Otherwise a credential that changed in code would look like one that the provider already has. If the read finds the resource gone, the result is `drift-recreate`.

If the read fails, plan and deploy fail, unless the record has a `pendingUpdate` (`mayUpdateUnread`). An update that stopped halfway can leave a resource whose `read` always throws, such as a Bedrock guardrail in the `FAILED` state, and only another update repairs it.

After a deploy that stopped before the read after an update (`needsRead`), deploy uses the result of `finishRead` for this comparison instead of reading again. Plan reads the resource, but does not record the outputs.

**Plan also reads a resource that may turn out not to change.** An `update` can depend only on params that are unknown until apply. If they get the values in the record, deploy finds no change, and then reads the resource for drift. `paramsWithoutChange` returns the params for that case, or `undefined` if a known difference makes the update certain. With those params, plan runs the same drift detection, and `withPossibleDrift` combines the result with the update:

| Drift | Planned node |
| :--- | :--- |
| None | The `update` |
| Only in fields that an update can change | `drift-update`, with the differences of both |
| In a field that only a replace can change | `drift-replace`, with the differences of both, and `known: false` in each `ReplaceField` |
| The resource is gone | `drift-recreate` |

Such a `drift-replace` is only possible, so plan handles it like any other possible replace (see [Outputs After An Update](#outputs-after-an-update)). Plan doesn't check it with `rejectReplace`, but deploy does once it knows the values. Deploy updates the resource instead if one of the unknown params changes. The drift then stays, and the next plan shows it.

A param that is unknown only in part counts as unknown. So plan can show a replace that another change in the same param rules out.

### Credential Planning

For a definite replacement, `createPlan` checks source values for the replacement and the dependents that must be recreated. It skips a source if it depends on a resource that deploy will create or replace. A possible replacement alone does not require a load.

For each kept resource (`noop`, `update`, or `drift-update` per `keepsResource`) with a non-`"creating"` record, `createPlan` calls `mintedCredentials` (`packages/reconciler/src/unobtainable-credential.ts`) to compute `rotates`:

- **Explicit `--credential` targets** – Always included in `rotates`.
- **Consumer mismatches** – `getCredentialsToMint` detects `no-version`, `consumer-added`, `consumer-create-unfinished`, and `consumer-behind` via `getChangedCredentials` against `record.params`.
- **Missing `rotate` handler** – Credentials needing a value without `producer.rotate?.[name]` go into `unobtainable` via `unobtainableCredential(...)`.

Whenever `rotates.length > 0`, `createPlan` marks those outputs `UNKNOWN_AFTER_APPLY` on `resource` so downstream consumers plan updates.

After planning any non-kept node, `planLateRotations` inspects `findCredentialMarkers(node.params)` for earlier kept producers that did not rotate that credential. For each match, it calls `rotatesForCreate`, appends the credential to `producerNode.rotates`, and re-plans kept siblings in `planned`. Sibling re-plans disable drift detection and merge drift diffs when `first.decision === "drift-update"`.

Such a sibling gets a second update in deploy, which can change its outputs after another resource has read them. At the `repair` node of each resource that depends on one, `createPlan` plans the resource again in the same way (see [Apply Graph](./durable-execution.md#apply-graph)). So plan shows the update or the replace that the `repair` node may make. The node combines the first decision with that later change:

| First decision | Later update | Later replace |
| :--- | :--- | :--- |
| `noop`, `update` | `update` | `replace` |
| `drift-update` | `drift-update`, with both diffs | `replace`, with both diffs |
| `create`, `drift-recreate` | The first decision | `replace` |
| `replace`, `drift-replace` | The first decision | The first decision |

A later replace of a resource that deploy has just created or replaced deletes the new instance. `planRepairOfNew` finds these. It compares the params of the first plan with the params now, and adds each param that can force the later replace to `replaceFields`, with `known: false`. Most params of a new resource are unknown in both plans, so it only counts a param whose refs or contributions take an output that deploy changes later. For a param that `deriveParams` gives, plan cannot tell what it read, so it counts the param if it is unknown. Plan can then show a replace that deploy never makes.

Deploy makes the rotation at the first resource that it really creates again. If the replace that needs the rotation is only possible, the rotation can come later than in the plan. `uncertainRotations` has these rotations. At the next resource that deploy does not keep and that takes the credential, plan again treats the earlier consumers as changed.

At the end of all units, `throwIfUnobtainable(unobtainable, identified)` throws `UnobtainableCredentialError`. Missing credentials are deduplicated by `<producer>.<name>`.

### Cycle Re-planning

`createPlan` plans resources in the order of the `decide` nodes of deploy's [apply graph](./durable-execution.md#apply-graph), so a resource that a cascade deletes is planned after the replace that deletes it. Before planning, it runs `assertCycleDeployable` on each unit, so a plan refuses the cycles that deploy refuses (see [Cycles](./durable-execution.md#cycles)).

For a cycle in which another member is not a `noop`, `createPlan` plans the placeholder again at its `full-decide` node, before the resources outside the cycle that need it:

- **Replaced output invalidation** – When `planResource` plans a replaced resource, it resets `resource.setOutput(null as any)`. It also replaces `physicalName` params with `unknownNames(resource)`.
- **Placeholder re-evaluation** – For a placeholder with `noop`, `update` or `drift-update`, the planner evaluates the new outputs without repeating the drift read. It keeps the earlier drift and combines the planned rotations from both passes.

## Delete Cascades

Replacements choose an ordering strategy and, for delete-first replacements, simulate cascading deletions of blocking dependents.

### Replacement Ordering

`replaceOrder` (`packages/reconciler/src/physical-names.ts`) returns `"create-first"` when the resource has a `physicalName` param, or when its class sets `replaceCreatesFirst` and a param forces the replace. It returns `"delete-first"` otherwise, also for a `replaceCreatesFirst` class when only `--replace` asks for the replace, as the replacement then has the same key. Any resource deleted because of a dependency cascade (`replacedDependency`) is always forced to `"delete-first"` regardless of its class.

### Blocking Dependents

For a `"delete-first"` replacement, `createPlan` takes the records to delete from the `del-for` nodes of the apply graph. A record that the graph deletes only the retired instances of is left out, and a record that two replaces reach is deleted by the first, or by the one in `renewed` if the first is only possible:

1. **Block predicate** – `createBlocksDelete` (`packages/reconciler/src/delete-cascade.ts`) checks `resolveResourceClass(registry, dependent.type)?.blocksDeleteOf.includes(dependency.type)`. Records with `kind === "credential-source"` or without a registered class never block deletes.
2. **Transitive collection** – `buildApplyGraph` follows the edges of each record, of its retired instances, and, for a record applied before the replace decides, its edges in code, through every record whose class blocks the delete of the next. A resource in code whose record uses the replaced resource, directly or through other records that block its delete, and whose code no longer reaches it, is usually applied before the delete, and the plan shows its update. Where that would make a loop in the graph, the fewest such resources that remove the loop are deleted first and created again, as deploy does. When the graph is left with a loop that goes through no cascade, `createPlan` throws the `ResourceCycleError` that deploy throws. When the loop goes through the cascade of a replace, the graph records the error in `unorderable`, and `createPlan` throws it only if it plans a delete-first replace of that resource that is in `renewed`, as deploy fails that resource only if it decides one.
3. **Cascade node projection** – Each cascaded ID is recorded in `cascaded.set(id, resource.id)` and removed from `edgesById` and `retiredEdgesById`. Unreplaced cascades run `assertChangeAllowed(..., { replace: true })`, if the replace is in `renewed`, and emit `decision: "replace"`, `replaceOrder: "delete-first"`, and `replacedDependency`.

### Broken Dependents

When a `"delete-first"` replacement sets `resource.deleteTakesDependents`, `createPlan` inspects remaining `edgesById` entries after removing cascaded IDs. Any declared resource still referencing `resource.id` populates `PlanNode.brokenDependents` in sorted order.

## Orphan Sweep Planning

After planning all declared units, `createPlan` simulates the end-of-deploy sweep using `sweptRecords` and `sweepSteps` (`packages/reconciler/src/orphan-sweep.ts`).

### Sweep Ordering

`sweptRecords(stateNodes, inCode)` selects every orphan (`!inCode.has(node.id)`) and every declared record with `node.retired?.length`. `sweptEdges` builds delete dependencies for each swept record:

- **Orphans** – Combines `node.dependsOn ?? []` with every `instance.dependsOn` in `node.retired`.
- **Declared records** – Uses only `retired` edges because the live resource now points to its replacement.

`orderSweep` calls `orderDeletes`, which runs `buildDepthLevels` over those edges. Dependents delete before dependencies. Records in a loop of edges, and the records that depend on them, delete first. Among them, each still comes after its dependents where the edges allow, and inside a loop, a record that no remaining record blocks the delete of (by `blocksDeleteOf`) goes next. Storage order breaks ties.

### Unregistered Types

`sweepSteps` resolves the class of each swept record with `resolveRecordClass` (`packages/reconciler/src/resource-registry.ts`). It first finds every record to keep, and only then lists the deletes. In a cycle, the delete order can put a dependency of an unregistered orphan before the orphan.

- **Credential source fallback** – Records with `kind === "credential-source"` receive a synthetic `RecordedSource` class whose delete requires no provider package.
- **Dependency retention** – If an orphan has no registered class, `keep` (`packages/reconciler/src/orphan-sweep.ts`) walks `edgesById` via `collectDependencies` and adds the orphan plus transitive swept dependencies to `kept`. It always emits a step with `keptDependencies` so every missing type surfaces.
- **Plan visibility** – `createPlan` checks `assertOrphanDeleteAllowed` on registered orphans and skips `kept` registered steps during simulation. An orphan that the sweep leaves in place gets a `keep-orphan` node. The exception is an orphan in `cascaded`: a delete-first replace may delete it before the sweep, so it stays `delete-orphan`.

### Retired Instance Nodes

`retiredNodes(stateNode)` expands each `RetiredInstance` entry into a `delete-retired` `PlanNode` carrying `retiredIndex`, `retiredAt`, `params`, and `dependsOn`:

- **Delete-first records** – Emitted immediately before the resource's own `replace` node (`deletedWithRecord.add(node.id)`).
- **Sweep records** – Emitted during the `sweepSteps` walk for every record with a registered class not in `deletedWithRecord`.

## Override Validation

CLI override flags (`--replace`, `--override-loss-protection`, `--credential`) are parsed and verified by `packages/reconciler/src/overrides.ts` before state mutations occur.

### Target Parsing

`parseReplaceTarget` and `parseCredentialTarget` (`packages/reconciler/src/overrides.ts`) split target strings from the right so IDs may contain `@` or `.`:

- **`parseReplaceTarget`** – Splits at `lastIndexOf("@")`. The suffix becomes `instanceHash` (lowercased) only when `at > 0` and it matches `/^[0-9a-f]{8}$/i`.
- **`parseCredentialTarget`** – Splits `variable` at `lastIndexOf("=")` and treats `@` as a hash delimiter only when `at > left.lastIndexOf(".")`. The remaining `<id>.<credential>` splits at `lastIndexOf(".")`.

### Instance Hashes

`instanceHash` (`packages/reconciler/src/overrides.ts`) binds overrides to a specific stage and physical primary key:

```ts [packages/reconciler/src/overrides.ts]
const key = primaryKeyNames(resource.schema)
  .sort()
  .map((name) => [name, record.output[name] ?? null]);
return createHash("sha256")
  .update(JSON.stringify([deploymentId, key]))
  .digest("hex")
  .slice(0, 8);
```

`withStateIdentifiers` populates missing `instanceHash` values on plan targets from non-`"creating"` records so `UnobtainableCredentialError` and `notation plan` print exact `notation deploy` commands.

### Precondition Checks

`assertOverrides` (`packages/reconciler/src/overrides.ts`) enforces all override invariants for `point: "plan" | "deploy"`:

- **Loss protection pairing** – Every ID in `overrideLossProtection` must appear in `replace`.
- **Replace targets** – Must exist in both `resources` and `records`, cannot be a `"creating"` record or credential source, and must carry a matching `instanceHash`. `deploy` requires the hash, `plan` validates it when given, and `assertHashWellFormed` rejects wrong-length hex suffixes.
- **Credential targets** – Must have unique `<id>.<name>`, exist in `resources` and non-`"creating"` `records`, and avoid credential sources or `--replace` on the same ID. The schema property must be `"credential"`, `resource.rotate?.[name]` must be absent, `instanceHash` must match, and `process.env[variable]` must be non-empty on `deploy`.
- **Replaced producers** – `assertNoPassedCredential` rejects `--credential` when a resource is replaced or recreated.

## Provider Package Loading

When resources are removed from TypeScript declarations, their types are no longer imported by the application graph. `@notation/core` loads missing provider classes dynamically from each state node's `provider` field.

### Package Discovery

`stateProviderPackages` (`packages/core/src/provisioner/resource-registry.ts`) collects sorted unique `node.provider` strings for state records whose `type` is absent from `resources`. It skips `kind === "credential-source"` records and throws if any record lacks a string `provider` field.

### Dependency Tree Resolution

`loadProviderRegistry` (`packages/core/src/provisioner/resource-registry.ts`) resolves each package without relying on hoisted root dependencies:

1. **Specifier validation** – Rejects any `provider` failing `/^@?[\w~-][\w.~-]*(\/[\w~-][\w.~-]*)*$/`. This blocks relative, absolute, and drive-letter file imports from state records.
2. **Root and tree resolution** – `resolvePackage` first calls `createRequire(path.join(root, "package.json")).resolve(name)`. On `MODULE_NOT_FOUND`, it walks `cachedDependencyDirs(root)` breadth-first; non-`MODULE_NOT_FOUND` errors fail immediately.
3. **Realpath symlink walk** – `dependencyDirs` locates the nearest `package.json` via `manifestDir(root)` and reads `dependencies`, `optionalDependencies`, and project-root `devDependencies`. `findPackageDir` resolves each dependency through `fs.realpathSync` so pnpm finds sibling dependencies next to real store directories.
4. **Builtin rejection** – Skips any resolved entry where `!path.isAbsolute(entry)`, blocking Node builtins such as `fs`.

### Export Filtering

`loadProviderRegistry` imports `pathToFileURL(entry).href` for each resolved file. It inspects top-level exports, `module.default`, and namespace export objects via `resourceClassesIn`, keeping classes where `Resource.provider === name`.

Any failure to validate, resolve, import, or match classes emits `reconciler.provider.load-failed` instead of aborting. `loadPlanProviderRegistry` emits warnings directly during `planApp`. `loadStateProviderRegistry` (`packages/core/src/provisioner/resource-registry.ts`) caches the package list in `notation:providers` and emits each warning inside `notation:providers:<encodedPackage>:emit` so later deliveries of the workflow avoid duplicate warnings.
