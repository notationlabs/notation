/**
 * A static check of an apply graph against the fake cloud of
 * `apply-graph-world.ts`. It finds the deletes that some schedule of the
 * graph runs while another record still uses the deleted instance and blocks
 * its delete. A deploy finds such a delete only if its timing is unlucky,
 * so the check covers states that the deploy tests pass by chance.
 */
import type { StateNode } from "@notation/state";
import { applyNodeId, type ApplyGraph } from "../src/apply-graph";
import type { DeployUnit } from "../src/cycles";
import { createBlocksDelete } from "../src/delete-cascade";
import type { ResourceRegistry } from "../src/resource-registry";
import type { TypeInfo } from "./apply-graph-world";

export type UnsafeDelete = {
  /** The node that deletes. */
  node: string;
  /** The record that it deletes. */
  deleted: string;
  /** The resource whose delete-first replace needs the delete. */
  replaced: string;
  /** The record that can still use the deleted one. */
  user: string;
  /**
   * Whether `graph.placeholderUses` lists the use. Deploy then refuses the
   * replace if `user` still uses the deleted record when it decides.
   */
  checked: boolean;
};

/**
 * Lists the unsafe deletes of the current instances of `records`, for the
 * delete-first replaces that the graph orders. A delete of X for a replace
 * of Y is safe when, for each record B whose current instance uses X and
 * blocks its delete, the graph has one of these nodes before the delete:
 *
 * - `B:del-for-Y`, if it deletes B's current instance.
 * - `B:apply`, if B's code does not use X and B is not a placeholder. If
 *   `B:del-for-Y` exists, it must come before too, as it deletes the retired
 *   instance that a create-first replace of B leaves.
 * - `B:full`, if B's code does not use X and B is a placeholder. Its apply
 *   node keeps an existing placeholder as it is.
 *
 * All nodes of the cascade of Y act on the same decision, so if the delete
 * runs, none of these nodes was skipped. The check covers only the current
 * instances, so it is complete only for records without retired instances.
 */
export function unsafeDeletes({
  graph,
  units,
  records,
  registry,
  types,
}: {
  graph: ApplyGraph;
  units: DeployUnit[];
  records: StateNode[];
  registry: ResourceRegistry;
  types: Record<string, TypeInfo>;
}): UnsafeDelete[] {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const recordById = new Map(records.map((record) => [record.id, record]));
  const codeOf = new Map(
    units.flatMap((unit) =>
      unit.members.map((resource) => [resource.id, { resource, unit }]),
    ),
  );
  const blocksDelete = createBlocksDelete(records, registry);
  const isCreateFirst = (id: string) =>
    Boolean(types[recordById.get(id)!.type.split("/").at(-1)!]!.createFirst);

  const before = new Map<string, Set<string>>();
  // The graph's nodes are in a topological order.
  for (const node of graph.nodes) {
    before.set(
      node.id,
      new Set(node.after.flatMap(({ id }) => [id, ...before.get(id)!])),
    );
  }

  const unsafe: UnsafeDelete[] = [];
  for (const node of graph.nodes) {
    if (
      node.kind !== "replace-delete" &&
      (node.kind !== "del-for" || node.retiredOnly)
    ) {
      continue;
    }
    const deleted = node.resourceId;
    const replaced = node.replaced ?? deleted;
    if (
      !recordById.has(deleted) ||
      isCreateFirst(replaced) ||
      graph.unorderable.has(replaced)
    ) {
      continue;
    }
    const earlier = before.get(node.id)!;
    for (const user of records) {
      if (
        user.id === deleted ||
        !(user.dependsOn ?? []).includes(deleted) ||
        !blocksDelete(user.id, deleted)
      ) {
        continue;
      }
      const delFor = nodeById.get(
        applyNodeId("del-for", user.id, { replaced }),
      );
      const delForBefore = delFor !== undefined && earlier.has(delFor.id);
      if (delForBefore && !delFor.retiredOnly) continue;
      const code = codeOf.get(user.id);
      const isPlaceholder =
        code?.unit.placeholders.includes(code.resource) ?? false;
      const movesAway =
        code !== undefined &&
        !code.resource.getDependencies().some(({ id }) => id === deleted) &&
        earlier.has(applyNodeId(isPlaceholder ? "full" : "apply", user.id)) &&
        (delFor === undefined || delForBefore);
      if (movesAway) continue;
      unsafe.push({
        node: node.id,
        deleted,
        replaced,
        user: user.id,
        // The check runs at `replaced:decide`, and only the placeholder's
        // apply node can have removed the use by then.
        checked:
          (graph.placeholderUses.get(replaced) ?? []).some(
            (use) => use.placeholder === user.id && use.deleted === deleted,
          ) &&
          before
            .get(applyNodeId("decide", replaced))!
            .has(applyNodeId("apply", user.id)),
      });
    }
  }
  return unsafe;
}
