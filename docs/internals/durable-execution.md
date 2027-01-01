# Durable Execution

The `@notation/reconciler/durable` driver expresses `deploy` and `destroy` as `@notation/durable` async-generator workflows. Notation owns desired-state decisions, cycle convergence, and provider lifecycles, while the durable runtime owns step journaling, non-blocking delays, and atomic store state.

## Workflow Architecture

Both `deploy` (`packages/reconciler/src/durable/deploy.ts`) and `destroy` (`packages/reconciler/src/durable/destroy.ts`) accept a `DurableStep` primitive and a `DurableStateBackend` (`packages/reconciler/src/durable/state-backend.ts`) tied to a `deploymentId` (`<app>:<stage>`).

### Pre-flight Steps

Before acquiring the deployment hold, `deploy` runs two checks:

- **Dependency presence** – `assertDependenciesPresent(opts.resources)` verifies that every dependency is in the deployment or already has an output.
- **Cached validation** – `step.run("notation:validate", ...)` runs `checkOverrides` and `validateKnownParams` once. Later deliveries of the execution replay the step, so they skip re-running `deriveParams`, re-checking `rejectChange` or `assertOrphanDeleteAllowed`, and re-collecting `UnobtainableCredentialError`.

Inside `withDeploymentHold`, `deploy` re-checks `opts.overrides` under `notation:overrides` against any prior holder's state. It finishes the reads of `~state` targets whose record has `needsRead` or `pendingDelete` (see [Recovery](./recovery.md#unfinished-reads)). It snapshots `~state` targets once under `notation:recorded-outputs` via `readRecordedOutputs`, calls `prefetchSources` with those outputs in the `notation:prefetch` step until that step has once succeeded, or at the first source `read` or `loadCredential` that runs in a delivery that replays the step (see [Secrets Engine](./secrets-engine.md#source-prefetching)), runs the [apply graph](#apply-graph), and finishes with the [cleanup graph](#cleanup-graph). A failure in the apply graph throws before the cleanup graph, so orphans and retired instances stay until a deploy succeeds. A dependent that the failed deploy did not move then keeps working against the retired instance that it still uses.

### Apply Graph

The apply graph creates, updates and replaces the resources in code. `buildApplyGraph` (`packages/reconciler/src/apply-graph.ts`) builds it from the deploy units of `orderDeployUnits` and the records at the start of the deploy, and `apply` (`packages/reconciler/src/durable/apply.ts`) runs it as a `step.dag` under the key `notation:apply`. Every delivery builds the same graph, because the records come from the step `notation:apply:list`. That step runs only when some class lists a type in `blocksDeleteOf`, since only then can a record block a delete.

Take an R2 bucket `bucket` with a lifecycle rule `rule` that uses it. The rule's class lists the bucket type in `blocksDeleteOf`, and the bucket is replaced delete-first. Each resource gets three nodes, and the rule's record gets a fourth:

| Node | What it does |
| :--- | :--- |
| `decide:bucket` | Computes params, reads drift, and decides create, update, replace or noop |
| `del-for:rule:bucket` | Deletes the rule, if `decide:bucket` chose a delete-first replace. Otherwise does nothing |
| `replace-delete:bucket` | Deletes the bucket, if `decide:bucket` chose a delete-first replace |
| `apply:bucket` | Creates, updates, or creates the replacement |
| `decide:rule`, `replace-delete:rule`, `apply:rule` | The same for the rule, after `apply:bucket` and after `del-for:rule:bucket` |

So `decide:rule` sees the rule's record after the cascade has run. If the cascade deleted it, the rule decides a create.

**A cascade is fixed when the graph is built.** For each resource Y with a record, whose class is replaced delete-first, `buildApplyGraph` follows the edges of the records, those of their retired instances and, for records applied before Y decides, their edges in code, through every record whose class blocks the delete of the next. Each record D it reaches gets a node `del-for:D:Y`, after `decide:Y` and after the `del-for` nodes of the records that block D. `replace-delete:Y` waits for all of them. The `del-for` nodes of one record are chained, so they never run at once. A resource whose class is replaced create-first has no such nodes, as deploy deletes its old instance only in the cleanup. It can still be in the cascade of another resource. A resource whose class sets `replaceCreatesFirst`, and that `--replace` names, does have them, as it is replaced delete-first unless a param also changed.

**A record applied before Y decides loses only its retired instances.** When `apply:D` comes before `decide:Y`, D's live instance already has its edges in code, so `del-for:D:Y` waits for `apply:D` and deletes only D's retired instances (`retiredOnly`). For this delete, another record E blocks D only through E's edges in state, and not through E's edges in code. An applied E points at D's live instance, which stays, so E's edges in code neither put E in Y's cascade nor order E's delete before D's. A placeholder with a stale edge is an exception, because its `apply` node does not move it (see Placeholders below).

**A dependent that code moves away from Y.** Take a record D in code that Y's cascade reaches by edges in state, directly or through other records, and whose code does not reach Y. Such a D can be handled in either of two ways:

- **Apply before.** `del-for:D:Y` deletes only D's retired instances, as for a record applied before Y decides, and waits for `apply:D`. That node moves D away from Y, so `replace-delete:Y` runs after D no longer uses Y. D is updated. When D is a cycle's placeholder, the node waits for `full:D` instead, because `apply:D` keeps an existing placeholder as it is (see Placeholders below), and only `full:D` updates it.
- **Delete before.** `del-for:D:Y` deletes D, and `decide:D` waits for it. D is created again after the replace.

A D whose code reaches Y is applied after Y, so it can only be deleted before. That is why only the other records are candidates for "apply before". A D that reaches Y only through another record counts too. In the scenario `records that block deletes through a removed resource, whose edges reverse in code` of `apply-graph.test.ts`, `x5` blocks the delete of `x2` only through `x3`, which code removes. If `x5` could only be deleted before, the graph would have a loop with no pair to switch, although an order exists.

Neither way gives a graph without a loop for every state. For example, take a record `r` that uses `y2`, and `y2` that uses `y1`, where every type blocks the delete of its own type, and code in which `y1` uses `r`. Deleting `r` before `y2` puts `decide:r` after `decide:y2`, which comes after the cascade of `y1`, which waits for `apply:r`.

**The fallback switches the fewest pairs.** `buildApplyGraph` first builds the graph with every pair as "apply before". If the graph has a loop, it searches breadth first for the smallest set of pairs to switch to "delete before". For each graph that has a loop, it builds a graph for each "apply before" pair on that loop, with that pair switched as well. The first graph without a loop is the result. Each "delete before" adds an edge from `del-for:D:Y` to `decide:D`, so switching every pair on a loop can create a new loop. A search that keeps its first switch can therefore reach a loop with no pair, where another switch would remove the loop. The scenario `a chain of four whose edges reverse in code, two of them replaced` reaches this: switching `[x3, x1]`, first in sorted key order (`[dependent, replaced]`), leaves a loop with no pair, while switching only `[x5, x3]` leaves no loop. The graph is built from records that a step has recorded, and the search tries the pairs in a fixed order, so every delivery picks the same pairs.

**Each group of connected loops is searched by itself.** Two loops are connected when the nodes of each wait for the nodes of the other. A group is described by the resources Y whose cascades its loops go through. A pair `[D, Y]` belongs to the cascade of Y, so two groups never have a pair in common, and the fewest switches of each group add up to the fewest of the whole graph. `PairSearch` in `apply-graph.ts` works in these steps:

1. Build the graph with the switches of every group that is ordered, without the cascades that are unorderable. If it has no loop, it is the result.
2. Otherwise, each set of connected loops in it joins the groups whose cascades it goes through, and the cascades that are in no group, into one group. A switch can connect two groups this way. If the loops go through the cascades of a single group only, which has no loop by itself, the switches of the other groups close them, so all groups are joined.
3. Search the groups that are not ordered, one graph each in turn. Each group's graphs leave out the cascades of the other groups. A loop that is not connected to the group's loops becomes a group of its own. Then go back to step 1.

A group joined in step 2 is searched again from the start. A join that would search the same group again, with the same cascades left out, stops the search instead: the cascades on the loop become unorderable, as below. In the random states below, 9 of the 1,290 that needed a search joined groups this way; the test `joins the groups that a loop of the whole graph connects, and searches them again` pins one of them.

**The groups share a budget of `FALLBACK_SEARCH_LIMIT` (1,000) graphs**, which counts those of steps 1 and 3. Each group's search grows exponentially with the pairs on its loops, but groups add up rather than multiply: ten copies of the chain of four need 22 graphs, where one search of all of them needed more than the budget. In the random tests, the most that a single state needed was a few hundred, and almost every graph needs only the first. The groups take turns, so a small group is ordered even beside a group that uses the rest of the budget. When the budget runs out, each group that is not ordered gives up: the cascades on the loop of its first graph become unorderable (below), with a `ResourceCycleError` that says that deploy gave up. Any loop that step 1 still finds makes its cascades unorderable too, without a further search, and step 1 builds the graph again; each such graph leaves out more cascades, so the build ends. A chain of nine records of a type that blocks the delete of its own type, where only the last uses the first in code, needs about 2,900 graphs, and the test `fails only the replace whose search for pairs to switch reaches its limit, deploys the rest, and converges on the next deploy` deploys it beside a chain of four.

A group without an order, such as the first state of the table below, no longer makes deploy refuse the replaces on other loops. The tests in `grouped-search.test.ts` compare the search with every set of pairs, from the fewest up, in random states: in 1,290 states that needed a search, at the seeds 1000 and 2000 with 50,000 states each, it switched the fewest pairs and refused no replace that some set of pairs orders. In 20,000 other random states, it builds the same graph as the single search before it, apart from the states over the limit.

The error says whether the loop goes through the cascades only, or through the turns of a credential chain as well (below).

**A loop that has no "apply before" pair makes its cascade unorderable.** No fallback can remove such a loop. Among the states without retired instances that the random tests below build, also at the seeds of `pok test slow`, only those in which a resource joins a cycle reach one (see the known gap under Placeholders below). The other known states that reach one keep a retired instance, which the cleanup graph would have deleted, so they follow only a deploy whose cleanup was skipped, after a failed apply, or failed:

| State | Why no order works |
| :--- | :--- |
| In Y's cascade, D's retired instance uses a record E, and E uses D's live instance | D's retired instance must be deleted before E, and E before D's live instance. The graph deletes a record in one node, `del-for:D:Y`, so no order of the nodes works |
| In Y's cascade, only D's retired instance blocks a record E | The cloud can delete D's retired instance at any time. The graph deletes it in `del-for:D:Y`, after `apply:D`, which can come after Y's replace, so the graph has a loop |

The graph is built before any `decide` node runs, so it plans a cascade for every resource with a record, including the many that the deploy will not replace. Refusing the deploy for any unorderable cascade would leave a failed deploy stuck on a replace that the next deploy does not make. For example, a failed cleanup that keeps `x3`'s retired instance can close a loop in the cascade of `x0`, although `x0` is the same in both versions of the code. So the refusal is lazy:

- `buildApplyGraph` records a `ResourceCycleError` in `ApplyGraph.unorderable` for each replaced resource of the loop, and builds the graph again without those cascades.
- `decideResource` throws the error only when the decision is a delete-first replace. That resource and the resources that need it fail, and the rest of the deploy runs. It throws a plain `Error` with the `ResourceCycleError` as its cause, as other nodes may have changed resources by then, and the graph refuses a whole deploy with that class. The class alone does not say that nothing changed, though: `full-decide:P` and the cycle check of the params step also throw it from a node.
- `createPlan` throws it only when it plans a delete-first replace of that resource.
- A loop that goes through no cascade still refuses the whole deploy and plan before any change.

The message names the resources on the loop and the replaced resource, and says to deploy the previous version of the code to delete a retired instance left from an earlier deploy, and then to deploy this version. When the code does not decide that replace, deploying it again also works, as the cleanup of a deploy without failures deletes the retired instance. When it does decide the replace, each deploy fails the replace and skips its cleanup, so only the previous version of the code clears the state. The deploy of the previous version can itself fail, and the deploy of this version after it then still succeeds.

The test `fails, before any change, the replace of a resource whose blocking records block each other's delete through a retired instance that an earlier deploy left` in `apply-graph.test.ts` reaches the first state: `d` is replaced create-first and `e` moves to the replacement, but a failed create skips the cleanup, so `d`'s retired instance still uses `e` when a later deploy replaces `y`. Both states are an accepted limit. An order of instances exists for each, but the graph has a node per record, not per instance, and state does not say which instance of `d` `e` uses. A cascade over instances would remove this limit, and is not built.

In `apply-graph.property.test.ts`, the graphs built from states without retired instances neither refuse nor leave out a cascade, unless every replace that they leave out is of a resource that joins a cycle. The tests count those graphs as `refusedJoins`. With retired instances, fewer than a tenth of the graphs do either. The default suite runs these tests at a single seed. `pok test slow` runs them at the seeds 1000 to 10000, with 20,000 graphs for each test, and runs the deploy tests at more seeds and counts. Run it when you change `buildApplyGraph`. Any other refusal of a state without retired instances, at any seed, is a bug, and its message names the scenario. The tests of the deploys after a failed deploy count a deploy that stays refused as `retired refusal`, and not as `stuck`, only if the graph without the retired instances has an order for the replace, and the previous version of the code and then this one converge. They fail if more than a few scenarios in a thousand end so.

The same tests check the graphs of these states for unsafe deletes (`unsafeDeletes` in `packages/reconciler/test/helpers/unsafe-deletes.ts`). An unsafe delete is one that some schedule of the graph runs while another record still uses the deleted instance and blocks its delete. The deploy tests find such a delete only when its timing or its state is unlucky. The check allows an unsafe delete only if `placeholderUses` lists the use, as `decide:Y` then refuses the replace while the placeholder still has the edge (see Placeholders below). The tests report the number of these graphs as `checked`. They also check that no two nodes of the same resource can run at once, as each can write the record. In the deploy tests, a deploy that fails only with that refusal counts as `known refusal` and not as a failure. The check does not cover deletes that a retired instance blocks.

**A new dependency waits for a record whose stale edge blocks its delete.** Take a resource X whose code has a dependency that X's current instance lacks, and a record Y in code whose current instance has a stale edge that blocks X's delete, directly or through the current instances of other records. If the new dependency reaches Y, by edges in code or of current instances in state, updating X before Y is applied closes a loop of blocking edges in the cloud, and no order of deletes can then break it. So `decide:X` waits for `apply:Y` with a `sequence` edge, unless `apply:Y` already waits for `decide:X`, or Y is a dependency of X. If Y fails, X is blocked, as it would be in a sequential deploy that stops at Y.

If the outcome of an update of X was not recorded (`pendingUpdate`), X's current instance can have the dependencies of either version. Then no dependency counts as one that X already has, so every dependency of X in code is treated as new. The edges that decide what a dependency reaches, and which records block X's delete, include the possible ones.

Only current instances count. A retired instance is never updated, so a dependency that only X's retired instance has is still new to X's current instance. And `apply:Y` does not remove an edge of Y's retired instance, so waiting for it would protect nothing, and would block X if Y fails. The edge is a `sequence` edge, as Y is not a dependency of X: with a `dependency` edge, a decide node whose record a cascade deleted would create X again against Y's record, as if X took Y's outputs.

For example, `x2` uses `x0`, and its type blocks `x0`'s delete. The next code replaces `x2` delete-first, drops its edge to `x0`, and makes `x0` use `x4`, which reaches `x2`. If `x2`'s delete fails and `x0` is updated anyway, the cloud holds the loop `x0 -> x4 -> x3 -> x2 -> x0`, and every later deploy fails to delete `x0` for `x2`'s cascade. With the wait, `x0` stays as it was until `x2` is applied. If `x2` uses `z` instead, which uses `x0` in both versions of the code, the loop `x0 -> x4 -> x3 -> x2 -> z -> x0` is the same, and only `x2`'s apply breaks it, so `x0` waits for `x2` there too. `z` is not held back for `x0`, as it keeps its edge.

Edges come in three kinds, which differ in what a failure of the earlier node does:

| Edge | Example | When the earlier node failed or was blocked |
| :--- | :--- | :--- |
| `dependency` | `apply:bucket` to `decide:rule` | The later node is blocked, unless a cascade of this deploy deleted its record and each code dependency still has a record without `"creating"`. Then it creates the resource against the dependency as it is |
| `sequence` | `decide:bucket` to `replace-delete:bucket`, and `apply:Y` to `decide:X` for a held-back dependency | The later node does not act |
| `ordering` | `del-for:rule:bucket` to `decide:rule` | The later node runs, and acts on the state it finds |

A blocked `del-for` node does not count against its record, so a deploy whose replace never decided delete-first reports nothing for the rule.

**Placeholders.** A cycle's placeholder P gets two more nodes, `full-decide:P` and `full:P`, for its second phase. P's first three nodes run under `notation:deploy:<id>:placeholder`. They use params without the contributions of the other members, and act only to create P, to replace it, or to recreate it after drift. Otherwise `apply:P` keeps P as it is and passes the drift read on. `full-decide:P` waits for the `apply` of every other member, and decides again with full params and that drift read. If it would create or replace P, it fails with `ResourceCycleError`, because the members already use P's outputs. Between the two nodes, the `obtain` nodes of P's producers act on that decision (see Credentials below). `full:P` then updates P. Both nodes of the second phase run under `notation:deploy:<id>:full`.

**A placeholder with a stale edge counts as applied only at its `full` node.** Take a placeholder P whose current instance has an edge that blocks the delete of Y, and that P's code no longer has. Y depends on another member of P's cycle in code, so `decide:Y` comes after `apply:P`. But `apply:P` keeps P as it is, and P still uses Y until `full:P`. So `apply:P` does not make P count as applied before Y decides, if P's current instance has such a stale blocking edge to any record. P is then handled as a dependent that code moves away from Y, and `replace-delete:Y` waits for `full:P`. The scenario `a placeholder with a stale edge to a resource that takes a credential of a member of its cycle` in `apply-graph.test.ts` failed in every deploy before this rule.

**A replace is refused while a placeholder of the same cycle still uses a record that it deletes.** The rule above does not apply when P's code reaches Y. `apply:P` then makes P count as applied, even if P keeps a stale edge. The smallest example has a P whose type blocks the delete of Y:

```text
state:  y []     p [y]                  m []
code:   y [p]    p [m, contribution]    m [y]
```

Y was outside P's cycle, and is a member of it in the new code. `full:P` waits for the `apply` of every other member, so it comes after `apply:Y` and cannot come before Y's delete. Only `apply:P` can end P's use of Y before the delete, and it does so only if it replaces P. The graph is built before any decision, so it does not know whether that happens.

`buildApplyGraph` therefore lists each such use in `placeholderUses`: the placeholder, and the record that it uses, which is Y or a record that Y's cascade deletes. When `decide:Y` decides a delete-first replace, it reads the placeholders' state records in a step, after `apply:P` and before any node of the cascade:

- If no placeholder still has the edge, the replace goes ahead.
- If one has it because its own `apply` node failed or was blocked, Y is blocked after it. The next deploy can replace the placeholder.
- Otherwise Y fails with an error that names the placeholder and the records, and deploy deletes none of them. Each later deploy of the same code fails in the same way. The way out is to first deploy a version of the code in which P no longer uses the records and Y is not in the cycle.

Plan refuses the same replace if it is certain and plan keeps the placeholder. If plan shows a replace of P or of Y that depends on a value known only during deploy, it does not refuse, and deploy can still do so.

The refusal is for safety. A state record shows a possible use, and does not prove that the provider would refuse the delete. It is also a limit of the graph, and not proof that no order exists. Deleting P first and creating it again would work, but deploy does not do that. No resource type that ships today can reach this state, because the types that can be a placeholder, `WorkerScript` and `LambdaFunction`, block no delete. A custom type can.

**Known gap: a replace that the graph refuses, of a resource that joins a cycle.** In code, each member of a cycle reaches every other member, through the contributions of the placeholder. So when Y joins a cycle, another member D that blocks Y's delete is never a candidate for "apply before", although D's first phase may not need Y. If D is deleted before Y, the graph can then have a loop with no pair to switch, and the replace of Y is refused although an order can exist. This is rare: a sweep found it in 2 of about 310,000 random states with a cycle and without retired instances. The refusals for a placeholder have the same gap. `packages/reconciler/test/helpers/order-search.ts` tries every order of the operations for a state, without the graph. In 40,000 random states, deploy refuses 55 replaces for a placeholder. The search finds no order that keeps the placeholder for 53 of them. For the other two, which are in the same state, updating D before the delete would have worked. Deploy deletes nothing in either case.

A deploy that decides this replace fails it, also when the same code is deployed again, unless the failed deploy has moved D away from Y in the meantime.

**Credentials.** Take an API token `token` whose `Value` credential is taken by two Worker secrets, `a` and `b`, and suppose `b` is replaced. The replacement receives the value of `Value`, which a new process does not hold, so the token must rotate it. Rotation revokes the old value, so `a`, which took the old value, must be updated after the rotation.

The graph gives the token an `obtain` node for each consumer, and each consumer a `refresh` node for each later turn that can rotate:

```text
apply:token ─▶ decide:a ─▶ obtain:token:a ─▶ apply:a ─▶ decide:b ─▶ obtain:token:b ─▶ apply:b
                                                 │                          │
                                                 └──▶ refresh:a:b ◀─────────┘
```

| Node | Resource it changes | What it does |
| :--- | :--- | :--- |
| `decide:b` | `b` | Decides, and lists in `received` the credentials that `b`'s operation receives. It obtains nothing |
| `obtain:token:b` | `token` | For each credential in `received` whose current version deploy does not hold, rotates it and writes the token's record, loads a source's value, or defers the `not-held` error (see [Secrets Engine](./secrets-engine.md#credential-acquisition)). Returns the token's versions |
| `apply:b` | `b` | Sets each received credential to the version that `obtain:token:b` returned, and runs the operation. It never rotates |
| `refresh:a:b` | `a` | If an `obtain` node of `b`'s turn rotated, and `a`'s record holds an older version, decides `a` again with the new versions and updates it |

These rules shape the edges:

- **The consumers of one producer run one at a time, or one batch at a time.** `decide:b` waits for `apply:a`, in a topological order of the graph without these edges. `decide:b` reads the token's version from memory, which `obtain:token:a` can change, and two `obtain` nodes would otherwise write the token's record at once. The chain is per producer, not per credential, for the second reason.
- **Consecutive consumers that do not wait for each other share a batch.** A batch takes the place of a turn in the chain. Its consumers decide at once. Each consumer whose decision receives no credential from the batch, such as a label update or a noop, applies it in an `early` node. Then the producer has a single `obtain` node for the batch, which rotates at most once. Then the other consumers apply with the new version, and the refresh nodes run after the batch. `chainOrder` orders the turns as before, and a turn joins the batch before it unless a node that acts on the decision of one waits for the start of the other, through any edges. A consumer that takes the credentials of several producers, or of a producer with several credentials, keeps a turn of its own. A consumer whose replace deletes it first shares the batch, as the graph is built before any decision: its `early` node leaves the decision to its `replace-delete` and `apply` nodes, which run after the batch's `obtain` node, as in the chain. The pairs to switch and the unorderable cascades are decided on the chain. If the graph with batches has a loop, deploy uses the chain, and plan builds the same graph. In about 124,000 random states where turns could share a batch, none fell back to the chain, and `batch-fallback.test.ts` checks this for a smaller sweep.

```text
decide:a ─▶ early:a ─┐
decide:b ─▶ early:b ─┼─▶ obtain:token:a ─▶ apply:a, apply:b, apply:c ─▶ refresh nodes
decide:c ─▶ early:c ─┘
```

- **A batch stops its rotation more often than the chain.** The `obtain` node of a batch rotates nothing if the decide or `early` node of any consumer in the batch did not finish, or the last node of any earlier consumer. In the chain, a consumer earlier in the order rotates before a later consumer decides, so a failure of the later consumer cannot stop that rotation. A consumer of the batch that needs a rotation is then blocked, and the next deploy finishes it. Consumers that need no rotation finish as usual.
- **Unrelated work waits longer for a slot.** The decide and `early` nodes of a batch are ready at once, so they take the slots of `--concurrency` before resources that take no credential. With 50 consumers and a concurrency of 10, the first unrelated resource finishes after about 260 ms instead of 80 ms, and the whole deploy takes 0.6 s instead of 2.5 s. With a concurrency of 1, the deploy takes as long as the chain.
- **The consumers of a producer that cannot rotate run at once.** A source, or a producer without a `rotate` operation, has a chain of its own, and its consumers do not wait for each other's turns. Its `obtain` nodes only load the source's value or defer the `not-held` error. They never change a version that a later `decide` node reads, and never block a consumer, so the turns need no order and there are no refresh nodes. The `obtain` nodes still run one at a time, by the chain of the nodes that write the producer's record (the last rule below). The first of them loads the value, and the later ones find it held.
- **Producers that share a consumer have one chain.** Take a second token `token2`, whose value `a` and `b` also take. `b`'s replacement receives both values, so `obtain:token:b` and `obtain:token2:b` both rotate. A refresh of `a` with one new value, and the other value as `a`'s record holds it, would send a value that the other rotation revoked. So the producers that can rotate and share a consumer, directly or through other producers, have one chain of turns, and a turn has an `obtain` node for each producer in the chain whose credential its consumer takes. `refresh:a:b` waits for every `obtain` node of `b`'s turn, and updates `a` once, with the new version of each credential that `a` takes. The `obtain` nodes of a turn run at once, so one can rotate while another fails. The refresh then uses the versions of those that finished: a failed `obtain` node rotated nothing, unless its producer has several credentials and a rotation after the first failed, so `a` keeps a live version of that producer's credentials. The `obtain` nodes of a turn also wait for the refresh nodes after the turn before, so that a rotation never revokes a version that one of them is about to send. Sequential deploy updated the consumers after each rotation, before the next one, so it never sent a revoked version either.
- **A turn goes after every turn whose start its end waits for.** A cascade can make `apply:a` wait for `decide:b`: when `b` moves away from `a` in code and is applied before `a`'s delete, `replace-delete:a` waits for `apply:b`. Ordering the turns by their `decide` nodes alone would then put `decide:b` after `apply:a` and make a loop, and the fallback would delete `b` first where the graph without the chain needs no fallback. So `buildApplyGraph` orders the turns by the waits of the graph as it is before the chain, with the chains of earlier producers in it, and by their `decide` nodes otherwise.
- **A chain can still switch a pair to "delete before".** When a cascade nests one consumer's turn inside another's, every order of the two turns makes a loop. The fallback then switches a pair that the graph without the chains applies before, as for any other loop. `buildApplyGraph` looks for this loop before it chains the nodes that write a record, as those chains follow a topological order, and on a graph with a loop they could close a second loop with no pair on it, which would leave out a cascade that the fallback can order. Plan builds the graph with the same chains, so plan decides the same fallbacks and replaces as deploy. The random tests in `apply-graph.property.test.ts` deploy every scenario in which a chain changes a cascade, and check that the graph has no loop, that plan and deploy agree, and that the deploy converges. The known examples of nested turns, such as the fixture `nestedTurns` in `apply-graph.test.ts`, came from a dependent that reaches Y only through another record. Such a dependent was deleted for Y's replace after `decide:Y`, inside Y's turn. It is now applied before, and the random tests find nested turns in far fewer states, about 1 in 200,000 graphs.
- **No rotation after a failure.** `obtain:token:b` waits for the last node of every earlier consumer of the token. If one of them failed or was blocked, the node rotates nothing, and `b` is blocked if it needs a rotation, because a rotation would revoke the value that the failed consumer still uses. A consumer that needs no rotation runs as usual.
- **No rotation beside a sibling that may not rotate.** `obtain:token:b` also waits for the last node of every earlier consumer of `token2`, when `b`'s turn has an `obtain` node of `token2`. If one of them failed or was blocked, `obtain:token2:b` may not rotate, and `b` can be blocked by it. A rotation of the token would then revoke the value that `b` still uses. So every `obtain` node of the turn sees the same earlier failures, and none of them rotates. This is stricter than needed when `obtain:token2:b` would need no rotation, as `b` could then run. Whether it needs one depends on the values that the process holds, which a redelivery can lose, so the rule uses only the outcomes of the nodes before the turn, which every delivery sees alike. An `obtain` node can still fail while a sibling rotates, and the refresh nodes after the turn then use the versions of those that finished.
- **Every consumer checks its own record once.** `refresh:a:a` follows the `obtain` nodes of `a`'s own turn, and reads `a`'s record even when nothing rotated. After a redelivery, `apply:a` can replay its operation from the journal with an older version than the token now has, and the record holds the version that the operation sent. This refresh then updates `a` in the same deploy.
- **A turn starts after the refresh nodes of the turn before.** A refresh updates a consumer again, which can change an output that a later consumer takes. If the later consumer decided before that refresh, it would decide on the old output. Where the output is in a param that forces a replace, and a record blocks that consumer's delete, its `repair` node cannot undo the decision, and every later deploy fails in the same way. So the decide node of each turn, and of each turn of a batch, waits for the refresh nodes after the turn or batch before it. The `obtain` nodes already waited for them.
- **A failed or blocked consumer can still need a new credential.** If the provider refuses to delete `b` after `obtain:token:b` rotates its token, the running `b` has a revoked token. After all rotations, the final node checks consumers whose own apply or full step failed or was blocked against their records, including bindings the new code dropped. If a read confirmed that the refusal left `b` in place, the node tries to update its credentials. It keeps the other params, config and dependencies in the record. The deploy still fails. If the last read or delete is unresolved, the provider forbids the update or the update fails, deploy emits `reconciler.credential.not-renewed`.
- **A consumer's refresh nodes run in the order of the turns**, so that none takes the record back to an older version.
- **A placeholder has a turn in the chain for each phase.** Its first turn runs from `decide:P` to `apply:P`, and only when its params without contributions take the producer's credential. Its second turn runs from `full-decide:P` through `obtain:token:P:full` to `full:P`. The second phase can receive a credential that the first did not. Examples are a credential that only a contribution from another member sets, or a value that the drift read of the first node found the remote lost. `full:P` takes the version that the `obtain` nodes before its second turn left, so P is refreshed only after its second turn, and after the `obtain` nodes that follow it.
- **Two placeholders of a cycle that take each other's credentials update one after the other.** An `obtain` node of one writes the record that the full nodes of the other read and write. So `full-decide` of the later placeholder, in the order of the cycle's placeholders, waits for `full` of the earlier one.
- **The nodes outside a resource's own sequence that write its record are chained**: its `del-for`, `obtain` and `refresh` nodes.

A refresh node's step keys hold a hash of the versions that it updates to, so an `obtain` node that rotates again in a later delivery refreshes the consumers again. The node first replays, or finishes, its rounds for the versions of earlier deliveries, because durable stops an execution that does not repeat its recorded steps. An operation of such a round that still has to run gets the newest value. A refresh decides with drift detection off and with the consumer's other credentials at the versions in its record. A producer without `rotate`, such as a source, gets `obtain` nodes and no `refresh` nodes.

**A resource that read an output before a refresh changed it.** A refresh updates `a` again, and an update can change an output of `a`, such as a revision. A resource `r` that reads the output can be applied before that. Deploy cannot always order `r` after the refresh, because `b`, whose turn the refresh follows, can depend on `r`. So `r` gets one more node:

| Node | Resource it changes | What it does |
| :--- | :--- | :--- |
| `repair:r` | `r` | If a `refresh` or `repair` node of a dependency of `r` acted, decides `r` again with the outputs as they are now, and applies the decision |

- **Which resources have a `repair` node.** Every resource in code that depends on a resource with a `refresh` or `repair` node. So a resource that reads an output of `r` has a `repair` node too.
- **No loops and no endless updates.** Only `repair` nodes wait for `repair` nodes, in the order of the dependencies. They are added after the search for an order has finished, so they cannot add a loop or a refusal. Each resource has at most one.
- **What it waits for.** The `refresh` and `repair` nodes of the dependencies of `r`, and every other node of `r`, of its dependencies and of the resources that depend on `r`. Those resources may still need `r` as it is, if the repair replaces it. If it does, their own `repair` nodes follow.
- **Cycles.** The other members of a cycle read only outputs of a placeholder that an update keeps. So a member does not wait for the placeholder's `repair` node, and the placeholder's `repair` node comes after those of the members.
- **After a redelivery.** The step keys hold a hash of the changes that the node follows. If a later delivery rotates again, the resource is repaired again.
- **After a failure.** The node does nothing if `r` itself failed. If the refresh of one dependency acted and that of another failed, `r` is reported as blocked.
- **A repair that deploy cannot make fails.** The deploy then fails for `r`, finishes the other resources, and says to deploy again. This happens if `r` must be replaced and is the placeholder of a cycle, has given its own credentials to other resources, or has a delete-first replace that a record blocks or that would delete its dependents too. It also happens if the operation needs a credential whose value deploy does not have in memory, as a rotation at this point would need another round of refreshes.

Plan follows the same nodes. When it plans a consumer again for a late rotation, it also plans the readers of that consumer again (see [Planner](./planner.md#credential-planning)).

**Other resources never see incomplete outputs.** A refresh of `a` runs at the same time as the decide nodes of the resources that read `a`, and so does the `full` node of a placeholder with the refreshes of the other members. An operation gets the new outputs in several steps: the params that it sent, the key that create returned, and then the read. If a resource decided between those steps, a missing output could make it decide a replace, and the `repair` node cannot undo the delete. So an operation builds the outputs in a local variable, and calls `setOutput` when the read has returned every required output:

| Case | What the other resources see |
| :--- | :--- |
| An update, or a create after a replace, is running | The outputs from before it |
| The operation or its read fails | The outputs from before it. The record gets the incomplete outputs, with `needsRead` |
| A refresh or a repair finds a record with `needsRead` or `pendingDelete`, from an earlier delivery | The outputs from before it, until `finishRead` has every output |
| A refresh or a repair takes over a resource, and the read lacks a required output | The outputs from before it. The node fails, and the next deploy reads or updates the resource. In an `apply` node, deploy goes on with the takeover, as no other resource reads the outputs yet |
| The first node of a placeholder keeps it, and its record lacks a required output | The outputs of a new read (`recoverOutputs`), as the other members read them before the second node runs |

The outputs from before a change can be old, but the `repair` node of the reader runs after the change and decides again.

**Replaces decided inside `apply`.** A takeover, a refresh or a repair can decide a delete-first replace after the cascade nodes have run. A credential is never in a param that forces a replace, as `assertNoReplaceOnlyCredential` refuses one, so a new version alone never makes a refresh replace. A refresh or a repair decides a replace when an output that the resource reads in such a param changed in an earlier refresh or repair, such as a computed output that the refresh's update of a dependency moved on. The node then deletes inline, and fails with a message that says to deploy again if a record still blocks the delete (`assertNoBlockingDependents`). The next deploy decides the replace in `decide`, and its cascade deletes the blocking records first.

After the graph, `throwIfFailed` reports the outcomes per resource, as for the cleanup graph below. Records that the cascades delete are instantiated with `instantiateRecord` before `step.dag` starts.

### Cleanup Graph

Deploy's cleanup and `destroy` delete records through the same code. Each caller makes a delete order, and `buildDeleteGraph` (`packages/reconciler/src/delete-graph.ts`) turns that order into a graph. `runDeleteGraph` (`packages/reconciler/src/durable/cleanup.ts`) runs the graph as a `step.dag` under the key `notation:cleanup`.

The callers make their delete orders as they did when they deleted one record at a time:

| Caller | Records and edges | Order |
| :--- | :--- | :--- |
| `cleanup` (deploy) | Orphans with their own edges and the edges of their retired instances. Records in code that list retired instances, with only the edges of those instances | `sweepSteps`. Records in a loop of edges, and the records that depend on them, come first, ordered by `orderDeletes`: each after its dependents where the edges allow, and inside a loop, a record that no remaining record blocks the delete of (by `blocksDeleteOf`) goes next. Storage order breaks ties |
| `destroy` | Every record, with the edges in code, the edges in the record and the edges of retired instances | `orderDeletes`, as described in [Recovery](./recovery.md#delete-order) |

In the graph, each delete waits for these deletes:

- **The deletes of its dependents** – A record that has an edge to it and comes earlier in the order. An edge that points back in the order belongs to a loop that the order has already broken, and is left out. So every edge points forward in the order, and the graph has no cycle.
- **The previous delete of its chain** – The deploy cleanup chains the records that it cannot order. `destroy` chains the members of each deploy unit. The members of a chain are deleted one at a time, in the order.

**A redelivery rotates nothing once the apply graph has finished.** The last node of the graph, `notation:apply:finished`, records in the `notation/deployment-applied` store that every other node has finished, and how often each `obtain` node rotated. A redelivery reads that record before it replays the graph. It then replays each recorded rotation and makes no new one, because no operation still needs a value. So the cleanup of a redelivery follows the same changes as the first one, and continues from its recorded steps.

Each delivery that rotates gets new versions, so its hash differs from those of every earlier delivery. The rules for what the cleanup keeps are the same in each cleanup. For example, it still keeps an orphan of an unregistered type with a warning.

State cannot tell which instance of a record a dependent uses, so a loop of records can hide an order of instances. For example, `x5`'s first retired instance uses `x3`'s first, and `x3`'s second uses `x5`'s second: the instances can be deleted in the order `x5`#1, `x3`#1, `x3`#2, `x5`#2, but by records, `x3` and `x5` block each other. `unblockLoops` (`packages/reconciler/src/delete-graph.ts`) makes some waits between two records of the same loop of recorded edges ordering-only, so that a refused delete in the loop does not stop the others:

- The deploy cleanup does this only when the earlier record's class blocks the later one's delete. The provider then refuses the later delete while the earlier record still uses it, so the wait adds no protection. A wait on an edge that does not block still holds, and keeps the record that a failed delete still uses.
- `destroy` does this for every wait in the loop. See [Recovery](./recovery.md#delete-order).

A failure travels along these edges differently:

| Edge | When the earlier delete failed or was blocked |
| :--- | :--- |
| The earlier record depends on this one | This record is blocked, and is not deleted |
| Chain only | This delete runs |

A node catches the failure of its own delete and returns it as an outcome, so `step.dag` never takes its fail-fast path for it. These errors still propagate and stop the run (`mustPropagate` in `packages/reconciler/src/durable/graph.ts`):

- `InfrastructureError`, so that the execution is delivered again.
- `DeploymentHoldLostError`. Nodes that have not started run no step, and a running node starts no new step.
- `WorkflowCancelledError`.
- `VersionConflict`, the failed write of a state record.
- `SourcePrefetchError`. A deploy fetches its sources once, so every node that reads a source would fail with the same error.

After the graph, `throwIfFailed` reports the outcomes. If a single delete failed and none was blocked, it throws the error of that delete unchanged. Otherwise it throws a `ResourcesFailedError` that lists every failed record with its message and stack, and every blocked record with the deletes it waited for. The stack of a failure holds the stacks of its causes too. The error keeps only strings and plain data, so the durable runtime can record it whatever the nodes' errors hold. The CLI prints the frames of each stack that are in the user's project, or the whole stack with `--debug`.

`step.dag` passes `opts.concurrency` (default `DEFAULT_CONCURRENCY`, 10) as its limit of nodes with a live step, in both graphs. The CLI's `--concurrency` flag sets it, and an execution saves it with its other run options. Each node's steps keep the keys they had before the graph, such as `notation:orphans:<id>:*`. The outcomes are kept in a map that each node writes only its own entry of, and that is read after `step.dag` returns. Node values are not recorded, so a later delivery rebuilds them by replaying the nodes.

`instantiateRecord` runs one at a time across nodes, because `collectResourceGraph` allows only one active collection.

### Durable Stores

`packages/reconciler/src/durable/stores.ts` defines two Valibot-backed stores prefixed with `notation/` so they never collide with application stores on a shared `StoreClient`:

- **`notation/resource-state`** – `resourceStateStore`, initialised to `null` per `${encodeURIComponent(deploymentId)}:${resourceId}`. Both the record and `retired[]` entries use `v.objectWithRest` so driver fields survive reads and writes.
- **`notation/deployment-hold`** – `deploymentHoldStore`, initialised to `{ holder: null }` per `deploymentId`. `holder` is `{ executionId, expiresAt }`, or a string written before leases.
- **`notation/deployment-target`** – `deploymentTargetStore`, initialised to `{ aws: null }` per `deploymentId`. `aws` is `{ accountId, region }`.

### Conditional State Sessions

`openStateSession` (`packages/reconciler/src/durable/reconcile.ts`) reads `opts.state.snapshot(resource.id)` under `persisted-record`. It returns a `ResourceStateSession` whose `persist` and `remove` generators mutate `resourceStateStore` against a mutable `SnapshotRef`:

- **Compare-and-set writes** – `persist` calls `store.updateFrom` and `remove` calls `store.deleteFrom` against `ref.current` (`instanceId` + `version`). Each write updates `ref.current` and throws `VersionConflict` if `!result.updated` or `!result.deleted`.
- **No write after a lost hold** – `persist` and `remove` throw `DeploymentHoldLostError` if `lease.lost` is true. The hold can be lost while the provider call before the write runs, and the version check does not show that. A write that an earlier delivery made is replayed and not checked: `persist` checks the lease in the updater, which does not run again, and `remove` first reads whether the record is still at the version it would remove. The effect of a create checks the lease before its lookup as well as before the create. If it has been lost, the lookup settles the effect as failed, because durable would otherwise look it up again later.
- **Retired record preservation** – `persist` keeps `current.state?.retired` when `next.retired === undefined` and strips empty arrays via `withoutEmptyRetired`. `assertNoRetired` rejects any `null` write or `remove` while retired instances exist.

### Registered Error Classes

`packages/reconciler/src/durable/errors.ts` registers custom error constructors with `registerErrorClass` so `instanceof` checks survive journal replay across process restarts:

- **`VersionConflict`**
- **`ResourceOperationPendingError`**
- **`ResourceNotFoundError`**
- **`ResourceAlreadyExistsError`**
- **`ValueValidationError`**
- **`SchemaStructureError`**
- **`ResourceTypeChangedError`**
- **`ResourceCycleError`**
- **`ResourcesFailedError`**

## Known Limits

Deploy accepts these limits. It fails with an error, or refuses before any change, unless the table says otherwise.

| Limit | What happens | What to do |
| :--- | :--- | :--- |
| **A rotation that leads to a replace with blocking records** | A refresh updates a resource, and W reads a changed output of it in a param that forces a replace. W takes the same credential. W is deleted first, and another record blocks that delete. The cascade nodes have already run, so deploy fails for W with `Cannot replace <id> in this deploy`. Every consumer that deploy reports as applied has the new value. W and the resources blocked by it keep the revoked value | The error names the param, the output it takes, and whose change the rotation was for. When the turns of several consumers share a batch, the graph does not say which of them needed the rotation, so the error names all of them. When it was for another resource's change, deploy again promptly, as W can't use the credential until then: the next deploy decides the replace in `decide:W` and deletes the blocking records first. When it was for W's own change, as when W is renamed, each deploy that replaces W rotates again and will likely fail in the same way, so the error says to change the code: W takes the output in a param that an update can change, or no longer uses it. Deploying again helps only if the provider stops moving that output |
| **A replace with blocking records that itself needs a rotation** | As above, but W already has the current value. Each deploy replaces W first, which needs a new value. The rotation updates the resource that W reads, and its output changes again. So every deploy fails with the same error. Deploy does not rotate a credential for W before it has decided W, and W reads the output by then | Change the code so that W takes the output in a param that an update can change, or does not take both the output and the credential |
| **The search for an order gives up** | The search for pairs to switch builds at most `FALLBACK_SEARCH_LIMIT` graphs for all groups of loops together (see [Apply Graph](#apply-graph)). Over the limit, deploy refuses the replaces on the loops of each group that it has not ordered, and applies the other resources. The error says that deploy gave up. It does not prove that no order exists. Once the budget is used up, a loop that the search has not yet ordered is refused without a search of its own | Deploy a version of the code that changes fewer of these resources, then this version. Deploying the same code again does not shrink the search: it builds the same search, unless the first deploy moved some of the records away |
| **A replace blocked by a retired instance after a failed deploy** | A deploy fails, so its cleanup does not run and a retired instance stays. By their records, the resources that the replace of Y must delete first then block each other's deletes in a loop. Each deploy of the same code refuses to replace Y, with `Deploy cannot order the changes to`, and deletes nothing for that replace (see [Apply Graph](#apply-graph)). It can stay refused where the sequential deploy before the apply graph got through after one or two more deploys. Each state that the random tests found needs resource types with both of these traits: a create-first type has a delete-first type in its `blocksDeleteOf`, and types block each other's deletes in a loop, which includes a type that blocks itself. No type that Notation ships has either trait, but a custom type can | Deploy the previous version of the code, then this version. The deploy of the previous version can itself report a failure, and still delete the retired instance. To avoid the state, don't give custom types both traits |
| **A new resource is replaced after a crash** | A redelivery has no credential values in memory, so it can rotate a credential that the first delivery had already rotated. The consumers are then updated again. If the first delivery had created a resource that reads an output of a consumer in a param that forces a replace, the redelivery creates it again and deletes the instance of the first delivery. Plan shows only the create, as it cannot foresee a crash | No action is needed. Each instance that such a replace deletes was created by the same deploy |
| **A create that deploy can't look up** | A class has no `find`, and the provider assigns its key, or the class has no `read`. The process stops after the provider accepted the create and before the create effect recorded its result. A redelivery has no lookup for the effect, and a later execution has no key in the `creating` record, so either one creates the resource again. The first resource has no record. Deploy emits `reconciler.create.repeated`, which the CLI prints as a warning. Of the shipped classes, `LambdaIntegration`, `AccountToken`, `AccessPolicy`, `FlagshipApp`, `GatewayList`, `TurnstileWidget`, `WebAnalyticsSite`, `AiGatewayPolicy`, `AiGatewayDataset`, `AiGatewayCustomProviderCost`, the `MagicTransit*` classes except `MagicTransitSiteNetflowConfig`, `D1Database`, `DNSRecord`, `KVNamespace`, `PipelinesStream`, `Queue` of `@notation/cloudflare`, `QueueConsumer`, `QueuesEventSubscription`, `Tunnel`, `TunnelVirtualNetwork`, `TunnelRoute`, `TunnelHostnameRoute`, `RulesList`, `InfrastructureTarget`, `WorkersRoute`, `AiGatewayCustomDomain`, `AiGatewayCustomProvider` and `AiGatewayModelAlias` are such classes. A create of the last seventeen, and of a `WebAnalyticsSite` with a `ZoneTag`, fails when the resource already exists, so deploy fails and doesn't create a second one. A later execution also creates again when the earlier execution recorded the effect's result but stopped before the `created` write, as only the earlier execution's journal holds the key | Find the stray resource at the provider, and delete it by hand. A `find` would close the window only where the provider lets deploy identify the resource before create returns: `LambdaIntegration` has no field that deploy sets and the provider keeps unique, an `AccountToken` that a `find` found would have no value until a roll, the name of an `AccessPolicy` or a `FlagshipApp` isn't unique, and a `find` of `D1Database`, `DNSRecord`, `KVNamespace`, `PipelinesStream`, `Queue`, `QueueConsumer`, `QueuesEventSubscription`, `Tunnel`, `TunnelVirtualNetwork`, `TunnelRoute`, `TunnelHostnameRoute`, `RulesList` or `WorkersRoute` would take over resources that deploy didn't create |
| **Another version continues an execution** | This version continues an execution of 0.40, the last release. [Upgrade Outcomes](#upgrade-outcomes) lists the points at which it stops instead, and what the older versions do. A version before 0.33 saves an assigned key only after the read-back, so a new execution after such a crash creates a find-less resource again, as in the row above. Continuing an execution of a newer version with an older one is not supported | Redeliver an in-flight execution with the new version before admitting a new one. If it fails or diverges, start a new execution (see [Embedded Runtime](../reference/embedded-runtime.md#upgrading-notation)) |
| **A credential in a param that cannot take one** | `KVValue.Key` is a param that only a replace changes, and `ContainerImage.BuildArgs` is `hidden`. Plan and deploy refuse a credential in either before any change, with `assertNoReplaceOnlyCredential` and `assertNoHiddenCredential` | Give the credential to a param that an update can change, such as `KVValue.Value`. A container image cannot take a credential at build time |

### Regression Histories

Each history is a minimised sequence of code, failures and deploys whose outcome deploy keeps. The random tests find such sequences by seed. These keep them by name, with the outcome at each step, so that a change that alters one fails a named test. The tests in `histories.test.ts` also repeat the deploy, which must change nothing, and destroy, which must leave nothing.

| History | Outcome that deploy keeps | Test |
| :--- | :--- | :--- |
| **Swapped routes** | Two routes swap integrations, and both integrations are replaced delete-first. Plan replaces `r1` and updates `r2`. Deploy deletes `r1`, then each integration, in one deploy | `apply-graph/histories.test.ts` |
| **A loop with an order beside a loop without one** | Plan refuses the whole plan with the message of the loop without an order. Deploy fails only that replace, and swaps the routes | `apply-graph/histories.test.ts` |
| **A loop of retired instances after a failed deploy** | Each deploy of the code refuses the replace of `y` before any change. Deploying the previous version deletes the retired instance, and this version then converges (see the row in [Known Limits](#known-limits)) | `apply-graph/histories.test.ts`; the refusal alone in `apply-graph/apply-graph.test.ts`, "deletes that deploy cannot order" |
| **A resource joins the cycle of a placeholder that uses it** | With the placeholder kept, deploy fails the replace before it deletes any record, and plan refuses it. With the placeholder replaced too, plan and deploy replace both | `apply-graph/apply-graph.test.ts`, "replaces a resource that joins the cycle of a placeholder that uses it" |
| **A late replace that records block, after another consumer's rotation** | The deploy fails with `Cannot replace w in this deploy`, names the rotation for the change to `secret:b`, and says to deploy again. No applied consumer holds a revoked value. The next deploy deletes the blocking record first and replaces `w` | `credentials/credential-rotation.test.ts`, "fails a replace that records block, and the next deploy replaces the consumer" |
| **A late replace that records block, after its own rotation** | Renaming `w` rotates the token in w's own turn, which moves the output that `w` reads. Each fresh deploy fails with the same calls and an error that names w's own change and says to change the code; an unrelated update still goes through. Once `w` no longer reads the output, the next deploy converges. If the provider stops moving the output, the next deploy replaces `w`. After a crash at any step, the redelivery names the same cause | `credentials/credential-rotation.test.ts`, "fails a replace whose own rotation changes what it reads" and "replaces it on the next deploy when the provider stops moving the output it reads"; `credentials/credential-crash.property.test.ts` (`slow`), "watcher renamed" |
| **A redelivery after a crash in the cleanup** | The redelivery rotates nothing, and its cleanup deletes every retired instance; the next deploy changes nothing. An instance whose delete the provider refuses stays retired in state, and the deploy fails until the delete succeeds. One exception is kept on purpose: an orphan whose type is not registered stays, and still holds the revoked value, while the deploy succeeds | `apply-graph/changed-outputs.test.ts`, "a redelivery after a crash in the cleanup" |
| **A deploy that another build continues** | See [Upgrade Outcomes](#upgrade-outcomes) | `upgrade/resume.test.ts`, `upgrade/upgrade.test.ts` (`slow`) |

### Upgrade Outcomes

This version continues a deploy or destroy that version 0.40 started. Durable sets two limits on that, which every new step must respect:

- **Outside a graph**, a new step stops the execution as `diverged` while the journal still has steps that the replay has not reached. `step.patched` returns false in that case, so a new step can go behind it.
- **Inside a graph node**, a new step runs, also when the old version has finished the work after it. A state write then fails with `VersionConflict`, because the record has moved on. Once the graph's result is recorded, it takes no new step at all.

**The execution keeps the old resource IDs.** Version 0.40 had IDs without the provider, and they are part of its step keys, effect IDs and records. `durable/old-run.ts` runs the rest of the execution with those IDs, and the next deploy renames them. Events and results already show the new ones.

It stops before it changes anything, and says which command to run, when it can't go on safely:

| When it stops | Why |
| :--- | :--- |
| AWS resources of the stage are in another account or region, or none of them has a known place | Version 0.40 didn't check the place, and this execution can't leave out the resources that are elsewhere |
| The rest of the execution would delete data | Version 0.40 never asked for approval |
| Another run has renamed the IDs in state | The old step keys no longer match the records |
| Two resources in the code now have the same old ID | The old ID doesn't say which one a step was for |

So this version leaves out a check that it added when the old version may have passed it:

| Check | How deploy knows that the old version may have passed it | Then |
| :--- | :--- | :--- |
| Source values, before the graph | `notation:validate` recorded null, and not a list of changes | The decide node of each delete-first replace checks the sources of the dependents that it deletes, if this version read the record |
| `pendingDelete`, before a delete | `persisted-record` was recorded without `guardsDeletes` | That delete runs without the mark. Every record that this version reads first gets the mark |
| New credentials for a failed consumer | `notation:validate` recorded null | A consumer that failed can keep a revoked credential until the next deploy |
| Local copy of a shared store | `step.patched("notation:check-local-copy")` returns false | The old version has already read the shared records |

`packages/reconciler/test/upgrade/upgrade.test.ts`, a `slow` test, kills the process of a first deploy at one point, then lets a process of another build continue from what it left. **Resume** redelivers the same execution. **Fresh** starts a new one after the lease ran out, after which the abandoned execution is redelivered (**stale**). A deploy of the same code follows both, and must leave the state and the cloud right, or change something once and then nothing.

`last->new` goes from v0.40.0 (`a4ce9e10`), the last release, to the checkout. `old->new` goes from v0.32.1 (`8dbd32af`, before the apply graph); `new->new` is the control. Run it with `pnpm exec vitest run --tags-filter slow packages/reconciler/test/upgrade`. It takes about a minute, or a few more the first time, when it extracts, installs and builds the old releases in `tmp/upgrade`. It needs the commits of those releases, so fetch them in a shallow clone. Each case leaves its store, cloud and trace in `tmp/upgrade/runs`.

`resume.test.ts` runs in every pull request and takes less than a second. It continues journals of v0.40.0, stored in `test/upgrade/journals`, with the source of the checkout. When it fails, a change to the steps stops the deploys that are in flight during an upgrade. Fix the change, and don't record the journals again. After a release, set `LAST_REV` in `upgrade.test.ts` to it and run the slow test with `RECORD_JOURNALS=1`, which records the journals of that release.

Types: `create` has a key that deploy chooses, `assigned-find` a key that the provider assigns and a `find`, `assigned-nofind` such a key and no `find`. `replace` replaces a resource create-first, leaving a retired instance. `rotate` rotates a producer's credential for a new consumer. `delete-first` replaces a resource delete-first, after a dependent that blocks its delete, also with a dependent that takes a value from a source. `delete-orphan` deletes a resource that left the code, and `delete-destroy` destroys two resources.

From v0.40.0, `last->new` has the outcomes of `new->new` in every case below, except that a deploy that v0.40.0 started does not give a new credential to the consumers that fail. The cases of deletes run from v0.40.0 only:

| Case | last->new and new->new resume | last->new and new->new fresh / stale |
| :--- | :--- | :--- |
| delete-first, delete-orphan and delete-destroy, before or after each delete, record removed, before the result | completed | completed / failed. In `new->new`, stale is completed when nothing was left to do |
| delete-first, replacement accepted but not recorded | failed, explicit | completed / failed |
| delete of a dependent failed | failed, with the error of the delete | completed / failed |

In the second row, deploy finds a resource with the key that it has just deleted, and does not take it over. The error says that the next deploy replaces it again. In the third row, the record of a resource whose delete lost its reply stays, until the next deploy checks it or deletes it again.

**A deploy of v0.32.1 stops as `diverged`, before any change, if a registered class lists a type in `blocksDeleteOf`.** Classes of `@notation/aws` and `@notation/cloudflare` do. Since 0.33 such a deploy records `notation:apply:list` before the graph, and an older journal has no such step. Start a new execution once the hold's lease has ended. The `old->new` column below is for apps without such a class.

The `batch` cases run `chain->new` in place of `old->new`. They go from v0.34.0 (`d9eb85f2`), in which each consumer of a credential takes a turn of its own, to the checkout, in which the consumers share a batch. A first deploy creates `p` and its consumer `c`, and the next adds the consumers `d` and `e`, so deploy rotates the key of `p`. The batch's `obtain` node has other step keys than the turns of v0.34.0, so the checkout rotates `p` again after a kill that follows the rotation. It then updates the consumers that v0.34.0 already updated or created, and creates the others once.

| Case | chain->new resume | chain->new fresh / stale | new->new resume | new->new fresh / stale |
| :--- | :--- | :--- | :--- | :--- |
| batch, after the rotate, rotate recorded | completed | completed / failed | completed | completed / failed |
| batch, new consumer created | failed, explicit | completed / failed | completed | completed / failed |

| Case | old->new resume | old->new fresh / stale | new->new resume | new->new fresh / stale |
| :--- | :--- | :--- | :--- | :--- |
| create, all six kill points but the last two | completed | completed / failed | completed | completed / failed |
| create, final record or before the result | failed, explicit | completed / failed | completed | completed / failed, or completed before the result |
| assigned-find, the same | as create | as create | as create | as create |
| assigned-nofind, creating recorded | completed | completed / failed | completed | completed / failed |
| assigned-nofind, accepted but not recorded | **duplicate, first one lost** | **duplicate, first one lost** / failed | **duplicate, first one lost** | **duplicate, first one lost** / failed |
| assigned-nofind, effect recorded | completed | **duplicate, first one lost** / failed | completed | **duplicate, first one lost** / failed |
| assigned-nofind, during the read | completed | **duplicate, first one lost** / failed | completed | completed / failed |
| assigned-nofind, final record or before the result | failed, explicit | completed / failed | completed | completed / failed, or completed |
| replace, accepted but not recorded, or effect recorded | completed | completed / failed | completed | completed / failed |
| replace, final record, around the retired delete, before the result | failed, explicit | completed / failed | completed | completed / failed, or completed before the result |
| rotate, before or after the rotate, rotate recorded, around the consumer's update | completed | completed / failed | completed | completed / failed |
| rotate, new consumer created | failed, explicit | completed / failed | completed | completed / failed |
| rotate, before the result | failed, explicit | completed / failed | completed | completed / failed |

"failed, explicit" is one of: `VersionConflict` on a record that the execution's own earlier write already advanced, `DeploymentHoldLostError` after the old execution released its hold, or a divergence, when the build does not repeat the steps that the old build recorded. The first two say to run the command again. A divergence comes from Durable, which names the step and not the remedy, and it needs a new execution too. None of them changes the cloud, with one exception: in `old->new` rotate, new consumer created, resume rotates the producer again, as the old build recorded its rotation under a step key that this build doesn't replay, and then fails on the consumer's record, which the old execution advanced. That consumer keeps the revoked value until the next deploy. In every case the next deploy finishes the work. A failed stale redelivery is `DeploymentHoldLostError` or a divergence, as the fresh execution took the hold.

No case leaves a revoked secret or a key that two records own. Only a delete that lost its reply leaves a record whose resource is gone, until the next deploy. Every duplicate is of a type with a provider-assigned key and no `find`. Only the `during the read` duplicate depends on the upgrade: the old build recorded the key after the read, and this build records it before.

Each duplicate now comes with the warning `reconciler.create.repeated` (see the row "A create that deploy can't look up" in [Known Limits](#known-limits)).

## Step Key Taxonomy

Every persisted step key and effect ID in `packages/reconciler/src/durable/index.ts` is part of the durable replay contract. Scopes URI-encode resource IDs so `:` delimiters stay unambiguous, while `state:` keys carry raw resource IDs because store handles outlive their opening scope.

### Workflow Step Keys

Top-level workflow steps use the `notation:` prefix:

| Key | Description |
| :--- | :--- |
| `notation:providers` | `@notation/core` provider package list |
| `notation:providers:<package>:emit` | Provider package load failure warning |
| `notation:validate` | Pre-hold overrides and known-param check. Returns the resources that deploy creates or replaces, and null up to 0.40 |
| `notation:overrides` | Post-hold override re-validation |
| `notation:unfinished-reads` | Which `~state` targets have a record with `needsRead` or `pendingDelete` |
| `notation:unfinished:<id>:*` | The read of such a target |
| `notation:recorded-outputs` | Initial `~state` reference snapshot |
| `notation:hold:inspect:<n>` | Read of the hold record in acquire attempt `<n>` |
| `notation:hold:now:<n>` | Clock reading in acquire attempt `<n>` |
| `notation:hold:acquire:<n>` | Compare-and-set that takes the hold in attempt `<n>` |
| `notation:hold:wait:<n>` | Wait for the holder to change or its lease to end, in attempt `<n>` |
| `notation:hold:emit:*` | `reconciler.hold.waiting` delivery |
| `notation:hold:release` | Hold release on completion |
| `notation:check-local-copy` | Check that a shared store does not hide records of the local database. `step.patched` with the same name records whether the execution makes it |
| `notation:replacement-sources:*` | Source values that a replace and its dependents take |
| `notation:apply` | `step.dag` of the apply graph |
| `notation:apply:finished` | Record that every node of the apply graph has finished |
| `notation:apply:list` | State list read for the cascades of the apply graph |
| `notation:deploy:<id>:*` | The `decide`, `replace-delete` and `apply` nodes of a resource |
| `notation:deploy:<id>:placeholder:*` | Those nodes, for a cycle's placeholder |
| `notation:deploy:<id>:full:*` | The `full-decide` and `full` nodes of a placeholder |
| `notation:deploy:<id>:replace:dependents:<dependent id>:*` | The `del-for` node of a record that blocks the delete of `<id>` |
| `notation:destroy:<id>:*` | Declared resource destroy scope |
| `notation:cleanup` | `step.dag` of the deletes of deploy's cleanup or of destroy |
| `notation:orphans:list` | State list read for deploy's cleanup or destroy |
| `notation:orphans:<id>:*` | Orphan delete scope |
| `notation:retired:<id>:*` | Retired instance cleanup scope for code records |

### Operation Step Keys

Scoped operation steps execute inside the enclosing resource, cycle, or sweep scope:

| Key | Description |
| :--- | :--- |
| `*:persisted-record` | Initial snapshot read in `openStateSession`. Its `guardsDeletes` is missing in journals up to 0.40 |
| `*:params` | Cached `getParams` evaluation |
| `*:physical-names` | Generated `physicalName` values |
| `*:drift-read:*` | Drift-check read scope |
| `*:output-read:*` | Post-noop missing-output read scope |
| `*:create:find` | Pre-create find lookup |
| `*:create:desired-find` | Find lookup with the params in code, after the lookup with the params of a `"creating"` record found no resource |
| `*:unfinished:*` | Read that an earlier deploy did not finish, in the decide node |
| `*:create:existing` | Existing key lookup after `ResourceAlreadyExistsError` |
| `*:create:remote:sent:<n>` | Credential versions in the params of a create attempt's first delivery, which the effect's input names |
| `*:create:remote:effect:<n>` | Single create attempt effect |
| `*:create:takeover:read:*` | Remote read during resource takeover |
| `*:taken-over:*` | Post-takeover decision and reconciliation |
| `*:remote:attempt:<n>` | Single read, update, or delete attempt |
| `*:remote:retry-delay:<n>` | Durable sleep between pending attempts |
| `*:delete:check-unconfirmed` | Checks for absence before removing an unfinished record when `requireCreateResult` prevents adoption by name |
| `*:delete:find` | Find lookup when deleting a `"creating"` record |
| `*:delete:read:*` | Read after a provider explicitly refused a delete |
| `*:dependents` | State scan for `deleteTakesDependents` |
| `*:retired:<n>:*` | Delete of retired instance `<n>` |
| `*:replace:dependents:params:<dependent id>` | Params of a cascaded dependent, for its `rejectChange` |
| `*:dependency-records` | Check that the dependencies of a resource a cascade deleted have records |
| `*:blocking:list` | State list read before a delete-first replace decided inside `apply`, a refresh or a repair |
| `*:drift-read:*` | Drift read of a placeholder in its first node |
| `*:replace:delete:*` | Delete-first replacement deletion half |
| `*:replace:create:*` | Replacement create half |
| `*:replace:create:retired-at` | Timestamp when create-first replace retires old instance |
| `*:credentials:needed` | Check of producer credentials needing minting |
| `*:credential:<name>:rotate` | Proactive credential rotation |
| `notation:deploy:<id>:obtain:<consumer id>[:full]:*` | The `obtain` node of producer `<id>` for a consumer, or with `:full` for the second phase of a placeholder |
| `*:credential:<id>:<name>:<n>:rotate` | Attempt `<n>` of an `obtain` node to rotate a credential and hold its value |
| `notation:deploy:<id>:refresh:<consumer id>[:full]:<versions>:*` | A `refresh` node of `<id>`, after the `obtain` nodes of `<consumer id>`'s turn, with a hash of the versions it updates to |
| `notation:renew:round:<n>` | Credential versions held after the graph finished its rotations |
| `notation:deploy:<id>:renew:<versions>:*` | Update a failed or blocked consumer using its recorded bindings |
| `*:hidden-params` | Params that state leaves out, for a `refresh` node that changes only the credentials |
| `*:round:<n>` | What a `refresh` or `repair` node ran for, in each delivery that rotated again |
| `*:credential:<id>:<name>:needed` | Whether deploy had no value in memory for a credential that an operation receives |
| `notation:deploy:<id>:repair:<changes>:*` | The `repair` node of `<id>`, with a hash of the changes by `refresh` and `repair` nodes that it follows |
| `*:recorded-versions` | The credential versions in a consumer's record, read by a `refresh` node |
| `*:credential-passed:<name>:passed` | `--credential` env value validation and version |
| `*:source-read:read` | Credential source read and warnings |
| `*:emit:<event>[:<operation>:<status>]` | Event delivery checkpoint |

Retired instances under `*:retired:<n>:*` are deleted oldest first.

### State Write Keys

Conditional state writes use `state:` keys constructed by `stateKey` in `reconcile.ts`:

| Key | Description |
| :--- | :--- |
| `state:persist:<id>` | Conditional create or update |
| `state:persist:<id>:creating` | Pre-create `"creating"` record write |
| `state:persist:<id>:created` | Key and sent params of a create that the provider answered, with `needsRead`, before the read |
| `state:persist:<id>:deleting` | `pendingDelete` before deleting a readable current instance |
| `state:persist:<id>:not-deleted` | Removal of this attempt’s `pendingDelete` after a refusal and a read that found the instance |
| `state:persist:<id>:updating` | `pendingUpdate`, before an update |
| `state:persist:<id>:observed` | Outputs of a read that an earlier deploy did not finish |
| `state:persist:<id>:taken-over` | Post-takeover `"create"` record write |
| `state:persist:<id>:restored` | Restored record or `null` after failed create |
| `state:persist:<id>:retired:<n>` | Removal of retired instance `<n>` from `retired[]` |
| `state:persist:<id>:promoted` | Retired instance that takes the place of the current one, which destroy deleted |
| `state:persist:<id>:credential:<version>` | Recorded new credential version marker |
| `state:delete:<id>` | Conditional store deletion |
| `state:<write>:<id>[:<stage>]:full` | Write by a placeholder's `full-decide` or `full` node |
| `state:<write>:<id>[:<stage>]:after-takeover` | Write following a takeover |
| `state:persist:<id>:credential:<version>:obtain:<consumer id>[:full]` | Write of a rotated version by an `obtain` node |
| `state:<write>:<id>[:<stage>]:refresh:<consumer id>[:full]:<versions>` | Write by a `refresh` node |
| `state:<write>:<id>[:<stage>]:renew:<versions>` | Write during credential renewal after a failure |
| `state:<write>:<id>[:<stage>]:repair:<changes>` | Write by a `repair` node |
| `state:delete:<id>:replace:<replaced id>` | Blocking dependent removal for `<replaced id>` |

Failed create restoration (`state:persist:<id>:restored`) writes `null` when no prior record existed, and `:after-takeover` suffixes nest per takeover.

### Create Effect IDs

Each create attempt runs via `step.effect` using a deterministic `effectId` formed by `createEffectId`:

```txt [Effect ID format]
notation:create:<encodedExecutionId>:<encodedResourceId>:<attempt>
```

If a create takes over an existing resource, `reconcileTakenOver` appends `/taken-over` to `shared.executionId` (`<executionId>/taken-over`). Recursive takeovers nest `/taken-over` so replacement creates in the same execution never collide on `effectId`.

## Scoped Execution

Reusable operations avoid step key collisions across call sites through `scopeStep` and `durableEmitter` (`packages/reconciler/src/durable/step.ts`).

### Step Scoping

`scopeStep(step, prefix, stateKey?)` wraps a `DurableStep` into a `DurableStepRunner`:

```ts [packages/reconciler/src/durable/step.ts]
export function scopeStep(
  step: DurableStep,
  prefix: string,
  stateKey?: string,
): DurableStepRunner {
  const scoped = (key: string) => `${prefix}:${key}`;

  return {
    run: (key, fn) => step.run(scoped(key), fn),
    effect: (key, descriptor) => step.effect(scoped(key), descriptor),
    delay: (key: string, ms: number) => step.delay(scoped(key), ms),
    store: step.store,
    stateKey,
    scope: (nested: string, nestedStateKey = stateKey) =>
      scopeStep(step, scoped(nested), nestedStateKey),
  };
}
```

Nested `scope()` calls prepend prefixes and inherit `stateKey` unless overridden. When `openStateSession` calls `persist` or `remove`, `stateKey()` appends `:${step.stateKey}` so writes across `full`, `replace:<replaced id>`, and `after-takeover` stay distinct in the journal.

### Event Checkpointing

`durableEmitter(step, emit)` checkpoints every emitted `ReconcilerEvent` inside `step.run`:

- **Deterministic keys** – `reconciler.operation.lifecycle` uses `emit:reconciler.operation.lifecycle:<operation>:<status>`; all other events use `emit:<event>`. Enclosing scopes separate multiple operations.
- **Duplicate tolerance** – If a process crashes after `emit(event)` returns but before the step commits, replay invokes `emit` again. Subscribers must tolerate duplicate delivery.

## Cycles

A cycle has a fixed shape in the apply graph: the placeholder's first three nodes, the other members' nodes, and the placeholder's `full-decide` and `full` nodes (see [Apply Graph](#apply-graph)). Deploy runs the cycle once, with no further passes, so it refuses before any change the cycles that this shape cannot apply. `assertCycleDeployable` (`packages/reconciler/src/cycles.ts`) runs in `notation:validate`, and the planner runs it too. It throws `ResourceCycleError` for:

| Cycle | Why the shape cannot apply it |
| :--- | :--- |
| Members whose classes block each other's delete, along the cycle's edges | A delete-first replace of one would have to delete the other first, and the other's delete waits for the first |
| A placeholder whose class blocks the delete of a member that it takes a contribution from | The placeholder's `full` node would have to run before that member's delete |
| A member that reads an output of the placeholder that an update can change | The member would read the output before `full:P` changes it |

An output that only a replace can change, such as an `immutable` computed output or a primary key, passes the third check (`onlyReplaceChanges` in `@notation/resource`). Deploy finds the outputs a member reads by planning its params with an output-read listener.

The third check at validate does not see every read. For example, member `b` takes a function contribution that reads `a.name` and then `a.version`. On the first deploy, `a` has no record, so reading `a.name` stops the function and validate never sees the read of `a.version`. Deploy runs the same check again inside `b`'s `params` step (`placeholderReads` in `decideResource`), so the check replays with the step:

1. `a`'s placeholder node creates `a` without its contributions, as on any first deploy of the cycle.
2. `b`'s `params` step reads `a.version` and throws `ResourceCycleError`. The step runs before `b`'s decision, so `b` gets no record and no operation.
3. The graph fails `b`'s node and leaves `full:a` as it is. Deploy throws `ResourcesFailedError`, which names `b` with the message of the `ResourceCycleError`.

**The state that this leaves is one that deploy writes anyway**: `a` exists, and its record holds params without the contributions. The next deploy finds `a`'s record, so validate sees the read of `a.version` and throws `ResourceCycleError` before any change.

## Pending Operation Retries

Cloud operations that have not converged throw `ResourceOperationPendingError`, which `retryPending` (`packages/reconciler/src/operations/operation.pending.ts`) translates into non-blocking durable waits.

### Retry Loop

`retryPending` exports `DEFAULT_MAX_OPERATION_ATTEMPTS = 30` and validates that `maxAttempts` is a positive integer (throwing `RangeError` otherwise). On each iteration `n` from `0` to `maxAttempts - 1`:

1. **Attempt execution** – Invokes `yield* attempt(n, context)`.
2. **Pending interception** – Catches `ResourceOperationPendingError`, saves `error.callbackContext`, and if `n + 1 < maxAttempts`, yields `step.delay(\`${key}:retry-delay:${n}\`, error.retryAfterMs)`.
3. **Exhaustion failure** – Rethrows non-pending errors immediately, or throws `PendingAttemptsExhaustedError` (message `... after ${maxAttempts} attempts`, `cause` and `pending` set to the last pending error) once `maxAttempts` are exhausted. `createResourceOperation` turns it into `ResourceCreationUnknownError` when the last attempt carried a `callbackContext`; see [Recovery](./recovery.md#record-restoration).

### Callback Context

Providers pass opaque progress cursors or polling tokens in `ResourceOperationPendingError.callbackContext`. `retryPending` passes `error.callbackContext` as the second argument to `attempt(n + 1, context)` so long-running operations resume polling without blocking a Node process.

### Error Scrubbing

`runPendingOperation` (`packages/reconciler/src/operations/operation.pending.ts`) wraps each `attempt` in `step.run(\`${key}:attempt:${n}\`, ...)`. It passes rejections through `scrubError(error)` so registered secret strings are stripped before persisting to the step journal.

## Deployment Hold

`packages/reconciler/src/durable/deployment-hold.ts` serialises workflows targeting the same `deploymentId` using `deploymentHoldStore`. The hold is a lease: the record names the holding execution and the time its lease ends.

```ts [packages/reconciler/src/durable/stores.ts]
holder: v.nullable(
  v.union([
    v.object({ executionId: v.string(), expiresAt: v.number() }),
    v.string(), // the format before leases, read as an expired lease
  ]),
),
```

Two parts keep the hold. The workflow acquires, checks and releases it, and the host process renews it with `keepDeploymentHold`. The workflow gets the host's `DeploymentHoldLease` as `opts.lease`. `withDeploymentHold` throws if the lease belongs to another execution or deployment.

### Hold Acquisition

`acquireDeploymentHold` can't wait with `hold.take`. `take` wakes only when the store changes, and a lease that expires writes nothing, so a run waiting in `take` for a crashed holder would never wake. Instead, it loops over attempts `n`:

```ts
const snapshot = yield* hold.get(`notation:hold:inspect:${n}`);
const now = yield* step.run(`notation:hold:now:${n}`, () => {
  if (lease.released) throw new DeploymentHoldLostError(deploymentId, executionId); // ← an aborted run
  return lease.clock();
}); // ← recorded, so a replay takes the same branch

if (holder === null || leaseEnd(holder) <= now) {
  const result = yield* hold.updateFrom(`notation:hold:acquire:${n}`, snapshot, (draft) => {
    draft.holder = { executionId, expiresAt: now + lease.duration };
  });
  if (result.updated) return hold;
  continue; // ← another run wrote the hold first
}

// first wait only: emit reconciler.hold.waiting
yield* hold.when(
  `notation:hold:wait:${n}`,
  (state) => holderId(state.holder) !== holderExecutionId,
  { deadline: leaseEnd(holder) }, // ← wakes when the lease it read runs out
);
```

- **Compare-and-set** – `updateFrom` fails if the record changed after the read. When several runs wait for the same crashed holder, the first write wins and the others read the new lease and wait again.
- **Timed wait** – `when` wakes when the holder changes (a release or another execution taking the hold), or at the `expiresAt` that the run read. A live holder has renewed by then, so the next attempt reads a later `expiresAt` and waits again.
- **Redelivery** – A delivery after an infrastructure error or a suspension replays the recorded `inspect`, `now` and `acquire` steps and returns the hold from the recorded `updateFrom`. The store's applied-steps ledger returns that result even if the process crashed between the write and its record. A new delivery never finds its own execution as the holder, because admission accepts only new execution IDs.
- **Released lease** – A run whose lease was released while it waited, such as after Ctrl-C in a host that goes on running it, fails with `DeploymentHoldLostError` in its next `now` step instead of taking the hold. The check runs inside the step, so a replay takes the same branch.
- **Journal growth** – Each wait behind a live holder adds three steps (`inspect`, `now`, `wait`), about one cycle per lease duration. A holder that runs for an hour adds about 200 steps, which a replay reads back without waiting.
- **Old format** – `leaseEnd` returns `0` for a string holder, so the first attempt takes it.
- **Waiting event** – `reconciler.hold.waiting` is emitted once per run under scope `notation:hold`, with `holderExecutionId`.

### Lease Renewal

The workflow can't renew its own lease. The runtime replays workflow code on each delivery, and between deliveries, such as during a `step.delay` for a retry, no workflow code runs. `keepDeploymentHold` runs in the host process instead:

- **Interval** – Every `DEPLOYMENT_HOLD_RENEW_INTERVAL` (15 s), it reads the record through the `StoreClient` and, if this execution is the holder, extends `expiresAt` to `clock() + DEPLOYMENT_HOLD_LEASE_DURATION` (60 s) with `updateFrom`. The write is not a workflow step.
- **Before acquisition** – The record doesn't name the execution yet, so the renewal does nothing.
- **Callers** – `runHoldingDeployment` (`packages/core/src/provisioner/workflows/hold-deployment.ts`), which `deployApp` and `destroyApp` use, checks `signal?.throwIfAborted()`, calls `keepDeploymentHold` with `storeClient: runtime.storeClient` and `clock: runtime.clock`, passes the lease to `createNotationRouter`, and calls `lease.stop()` when the run ends. Passing `runtime.clock` keeps lease expiry aligned with a remote state store even when the host machine's clock is skewed. `NodeDurableRuntime.run` does not manage the hold because it runs any workflow with a prebuilt router; `NodeDurableRuntime` exposes both `storeClient` and `clock` for hosts that call `keepDeploymentHold` themselves.

### Lease Checks

`withDeploymentHold` gives `body` a step wrapped by `guardStep`, which calls `lease.assertHeld()` inside every `step.run` and inside the `perform` of every `step.effect`, except event delivery. This covers each step inside the hold, not only cloud operations. Because the check runs inside the step, a step that replays its recorded result skips it. `guardStep` also requires a string key on every `step.run`, because a step without a key is keyed by its call site, which would be inside `guardStep`.

After half a lease duration, `assertHeld()` renews before proceeding. It measures time from when the process sent the last confirmed renewal, using the greater of elapsed wall time and process uptime. If the hold no longer names this execution, the run fails with `DeploymentHoldLostError`.

Inside the step, `guardChanges` repeats the [check before provider writes](./state-store.md#lock-check). A request already sent may still succeed. Resource writes check the record version and local `lease.lost` flag. The shared coordinator also checks ownership in the write transaction.

### Hold Release

`withDeploymentHold` releases the hold under `notation:hold:release` when `body()` completes. When `body()` throws a terminal error, it calls `lease.release()` outside a step, because durable refuses a new step while recorded steps have not been replayed. The release clears `holder` only if it still names this execution, so a run that failed with `DeploymentHoldLostError` leaves the new holder alone. Two cases keep the hold:

- **Infrastructure error** – On an infrastructure error the host tries to renew. A confirmed loss ends the execution. Otherwise the dispatcher can redeliver under the same hold.
- **Process stops** – A crashed process never reaches the release step. Its renewals stop, and the lease expires within 60 seconds.

On `SIGINT` or `SIGTERM`, the CLI aborts the `signal` passed to `deployApp` or `destroyApp`, which stops handshake retries in `NodeDurableRuntime.open()` or calls `lease.release()` if the hold is active. `release()` stops the renewal, marks the lease as lost so the next `assertHeld()` throws, and clears the record with a conditional write if this execution holds it. A re-run then starts at once. The CLI exits after the release, so the execution stays unfinished in the state store (`.notation/workflows.db` or the remote coordinator). In a long-lived host the runtime goes on running the execution until it fails with `DeploymentHoldLostError`, at its next `assertHeld()` or, if it was still waiting for the hold, at its next `notation:hold:now:<n>` step, and a runtime that the host supplied stays busy until then.

## Stateless Deployment Execution

When `deployment.state === false`, `deployStatelessApp` (`packages/core/src/provisioner/workflows/workflow.deploy.ts`) bypasses `NodeDurableRuntime`, deployment holds, and the durable apply graph, calling `deployStateless(resources, scope, emit?)` (`packages/reconciler/src/stateless.ts`) directly.

### Pre-flight Validation and Ordering

Before making any provider call, `deployStateless` validates the entire graph:

1. **Driver check** – Maps every resource through `statelessDriver(resource)` (`packages/resource/src/stateless.ts`) and throws `${resource.id} is stateful` if any resource lacks a stateless driver.
2. **Closed-graph check** – Checks dependencies by object identity, not ID string. Each dependency must belong to the graph or be a credential source already prepared by the same `statelessRun`, such as the [managed store token](./state-store.md#managed-store-lifecycle).
3. **Acyclic ordering** – Runs `buildDepthLevels` (`packages/reconciler/src/dependency-graph.ts`) and throws `ResourceCycleError` if `unordered.length > 0`. Stateless mode has no stored state to anchor a placeholder cycle, so every cycle is rejected before any read or write runs.

### Execution Loop

`deployStateless` creates an in-process `StepRunner` (`createStepRunner()`), generates a single `executionId = randomUUID()`, and allocates a per-deploy credential cache `values = new Map<string, unknown>()`. It then iterates `levels.flat()` sequentially:

- **Credential sources (`deploy === "source"`)** – Verifies `isCredentialSource(resource)`, validates params (`"deploy"`), calls `readSource(resource, params, { ...scope, executionId, id }, undefined)` with `undefined` prior state (no `prefetch`), writes `decideSource(resource, undefined, params, result).output` to `resource.setOutput(...)`, and emits `reconciler.deploy.decision` with `"noop"`.
- **[Writable credentials](./secrets-engine.md#writable-credentials) (`{ write }`)** – Calls `write(context)` before preparing the source. A write reports `"create"` or `"update"` through `context.change`. Otherwise the run reports `"noop"`.
- **Resource drivers (`deploy(resource, context, options)`)** – Invokes the driver with a `StatelessDeployContext` whose three methods reuse the reconciler's existing retry and secret helpers without writing durable state:

| Method | Implementation |
| :--- | :--- |
| `context.until(read, confirmed?, retryAfterMs = 1000)` | Runs `read` inside `runOperation(retryPending(step, id, ...))` and throws `ResourceOperationPendingError` with `retryAfterMs` whenever `confirmed` returns `false` |
| `context.change(kind, write)` | Emits `reconciler.deploy.decision`, runs `write` inside `runOperation(runPendingOperation(step, id, ...))` with `callbackContext` preserved, and marks `changed = true` |
| `context.credential(marker)` | Verifies `marker.$credential.resource` is a dependency matching `getCredentialVersion(source, name)`, loads via `source.loadCredential` once per `version`, scrubs strings with `recordSecretStrings`, validates under `"load"`, and caches the value in `values` |

Polling via `context.until` uses the standard `maxOperationAttempts` retry budget, and `context.change` emits `"create"` or `"update"`. After `deploy` resolves, `deployStateless` writes the returned object to `resource.setOutput(output)` for downstream dependents and emits `decision: "noop"` if `context.change` was never called. Removed resources are never tracked or deleted, and interrupting the process relies on each stateless driver's live-read idempotency on the next run.
