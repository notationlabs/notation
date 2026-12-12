/**
 * A static check of an apply graph against the fake cloud: before each node
 * that deletes the current instance of a record X, for a delete-first
 * replace of Y, every record B whose current instance uses X and blocks its
 * delete must be off X on every schedule. That holds when the node waits,
 * through any edges, for one of:
 *
 * - `B:del-for-Y` that deletes B's current instance;
 * - `B:apply`, when B is in code, is not a placeholder, and its code does
 *   not use X (an update moves it off X; a create-first replace leaves a
 *   retired instance, so `B:del-for-Y` must come before as well, if any);
 * - `B:full`, when B is a placeholder whose code does not use X. Its apply
 *   node keeps an existing placeholder as it is.
 *
 * And every record whose retired instances use X and block its delete must
 * have its `del-for-Y` node before.
 *
 * The nodes of one cascade act on the same decision, a delete-first replace
 * of Y, so none of the nodes above is skipped when the delete runs.
 */
import type { BaseResource } from "@notation/resource";
import type { StateNode } from "@notation/state";
import { applyNodeId, type ApplyGraph } from "../../src/apply-graph";
import type { DeployUnit } from "../../src/cycles";
import { createBlocksDelete } from "../../src/delete-cascade";
import type { ResourceRegistry } from "../../src/resource-registry";

export type Unsafe = {
  /** The node that deletes. */
  node: string;
  /** The record that still uses the deleted one. */
  user: string;
  /** Whether the user is a placeholder whose apply node was before. */
  placeholderApplied: boolean;
  retired: boolean;
};

export function unsafeDeletes(
  graph: ApplyGraph,
  units: DeployUnit[],
  records: StateNode[],
  registry: ResourceRegistry,
  /**
   * The resources that deploy replaces whatever the state: a placeholder
   * among them is created again by its apply node, not kept.
   */
  replaced: ReadonlySet<string> = new Set(),
): Unsafe[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const resources = units.flatMap((unit) => unit.members);
  const resourceById = new Map(resources.map((r) => [r.id, r]));
  const placeholders = new Set<BaseResource>(
    units.flatMap((unit) => unit.placeholders),
  );
  const blocksDelete = createBlocksDelete(records, registry);
  const ancestors = new Map<string, Set<string>>();
  // The graph's nodes are in topological order.
  for (const node of graph.nodes) {
    const set = new Set<string>();
    for (const { id } of node.after) {
      set.add(id);
      for (const other of ancestors.get(id)!) set.add(other);
    }
    ancestors.set(node.id, set);
  }
  const out: Unsafe[] = [];
  for (const node of graph.nodes) {
    const deletesCurrent =
      node.kind === "replace-delete" ||
      (node.kind === "del-for" && !node.retiredOnly);
    if (!deletesCurrent) continue;
    const x = node.resourceId;
    if (!records.some(({ id }) => id === x)) continue;
    const y = node.kind === "replace-delete" ? x : node.replaced!;
    const before = ancestors.get(node.id)!;
    for (const record of records) {
      if (record.id === x || !blocksDelete(record.id, x)) continue;
      const delFor = applyNodeId("del-for", record.id, { replaced: y });
      const deleted = before.has(delFor) && !byId.get(delFor)!.retiredOnly;
      if (
        (record.retired ?? []).some(({ dependsOn }) => dependsOn.includes(x))
      ) {
        if (!before.has(delFor)) {
          out.push({
            node: node.id,
            user: record.id,
            placeholderApplied: false,
            retired: true,
          });
        }
      }
      if (!(record.dependsOn ?? []).includes(x) || deleted) continue;
      const resource = resourceById.get(record.id);
      const usesInCode =
        resource?.getDependencies().some(({ id }) => id === x) ?? true;
      const placeholder = resource ? placeholders.has(resource) : false;
      const moved =
        resource &&
        !usesInCode &&
        before.has(
          applyNodeId(
            placeholder && !replaced.has(record.id) ? "full" : "apply",
            record.id,
          ),
        ) &&
        (!byId.has(delFor) || before.has(delFor));
      if (moved) continue;
      out.push({
        node: node.id,
        user: record.id,
        placeholderApplied:
          placeholder && before.has(applyNodeId("apply", record.id)),
        retired: false,
      });
    }
  }
  return out;
}

/**
 * The resources of a scenario that the next deploy replaces in any state:
 * those forced, and those whose keys change.
 */
export function surelyReplaced(scenario: {
  old: { id: string; deps: { id: string; key: boolean }[] }[];
  next: { id: string; deps: { id: string; key: boolean }[] }[];
  forced: string[];
}): Set<string> {
  const keys = (deps: { id: string; key: boolean }[]) =>
    JSON.stringify(
      deps
        .filter((d) => d.key)
        .map((d) => d.id)
        .sort(),
    );
  const old = new Map(scenario.old.map((r) => [r.id, keys(r.deps)]));
  return new Set([
    ...scenario.forced,
    ...scenario.next
      .filter((r) => old.has(r.id) && old.get(r.id) !== keys(r.deps))
      .map((r) => r.id),
  ]);
}
