/**
 * Records with retired instances, and one cloud that they can describe: each
 * edge to a record with several instances uses a random one of them.
 */
import type { StateNode } from "@notation/state";
import { instanceGraph, type RecordedInstance } from "../../src/instances";
import { applyNodeId, type ApplyGraph } from "../../src/apply-graph";
import type { DeployUnit } from "../../src/cycles";
import type { ResourceRegistry } from "../../src/resource-registry";
import type { Scenario } from "../apply-graph-world";
import type { Instance, OracleInput } from "./oracle";

export const nameOf = (id: string, generation: number | "current") =>
  generation === "current" ? id : `${id}~${generation}`;

/** Names each instance, and picks the instance that each edge uses. */
export function withInstances(
  records: StateNode[],
  registry: ResourceRegistry,
  r: () => number,
): StateNode[] {
  const named = records.map((node) => ({
    ...node,
    output: { name: node.id },
    retired: node.retired?.map((instance, index) => ({
      ...instance,
      config: {},
      output: { name: nameOf(node.id, index) },
      retiredAt: "2026-01-01T00:00:00.000Z",
    })),
  })) as StateNode[];
  const { byRecord } = instanceGraph(named, registry, new Map());
  const pick = (edges: string[] = []) =>
    Object.fromEntries(
      edges.flatMap((id) => {
        const options = byRecord.get(id);
        if (!options) return [];
        const key = options[Math.floor(r() * options.length)]!.key;
        return key ? [[id, key]] : [];
      }),
    );
  return named.map((node) => ({
    ...node,
    dependsOnInstances: pick(node.dependsOn),
    ...(node.retired
      ? {
          retired: node.retired.map((instance) => ({
            ...instance,
            dependsOnInstances: pick(instance.dependsOn),
          })),
        }
      : {}),
  })) as StateNode[];
}

/** The oracle's input for the cloud that `records` describe exactly. */
export function inputFromRecords(
  scenario: Scenario,
  records: StateNode[],
  registry: ResourceRegistry,
): OracleInput {
  const isSource = (type: string) => Boolean(scenario.types[type]!.source);
  const old = new Map(scenario.old.map((resource) => [resource.id, resource]));
  const order = new Map(scenario.old.map(({ id }, index) => [id, index]));
  const { all, byRecord } = instanceGraph(records, registry, new Map());
  const live: Instance[] = [];
  for (const instance of all) {
    const resource = old.get(instance.recordId)!;
    if (isSource(resource.type)) continue;
    const used = instance.edges
      .filter((id) => !isSource(old.get(id)!.type))
      .map((id) => ({
        id,
        name: nameOf(
          id,
          byRecord
            .get(id)!
            .find(({ key }) => key === instance.instances![id])!.generation,
        ),
      }));
    const isKey = (id: string) =>
      instance.generation === "current" &&
      order.get(id)! < order.get(resource.id)! &&
      resource.deps.some((dep) => dep.id === id && dep.key);
    live.push({
      name: nameOf(instance.recordId, instance.generation),
      rid: instance.recordId,
      type: resource.type,
      keys: used.filter(({ id }) => isKey(id)).map(({ name }) => name),
      links: used.filter(({ id }) => !isKey(id)).map(({ name }) => name),
    });
  }
  return {
    types: scenario.types,
    live,
    current: new Map(
      live.filter((i) => i.name === i.rid).map((i) => [i.rid, i.name]),
    ),
    next: scenario.next,
    forced: scenario.forced,
  };
}

/**
 * The deletes of a cascade that can run, on some schedule that the graph
 * allows, while an instance that blocks them still uses the deleted one.
 * `records` have the exact instance of each edge.
 */
export function unsafeInstanceDeletes(
  graph: ApplyGraph,
  units: DeployUnit[],
  records: StateNode[],
  registry: ResourceRegistry,
  isDeleteFirst: (id: string) => boolean,
): { node: string; user: string }[] {
  const resources = units.flatMap((unit) => unit.members);
  const resourceById = new Map(resources.map((r) => [r.id, r]));
  const placeholders = new Set(
    units.flatMap((unit) => unit.placeholders.map(({ id }) => id)),
  );
  const instances = instanceGraph(records, registry, new Map());
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const ancestors = new Map<string, Set<string>>();
  for (const node of graph.nodes) {
    const set = new Set<string>();
    for (const { id } of node.after) {
      set.add(id);
      for (const other of ancestors.get(id)!) set.add(other);
    }
    ancestors.set(node.id, set);
  }
  const out: { node: string; user: string }[] = [];
  for (const node of graph.nodes) {
    if (node.kind !== "del-for" && node.kind !== "replace-delete") continue;
    const y = node.replaced ?? node.resourceId;
    if (!isDeleteFirst(y) || graph.unorderable.has(y)) continue;
    const before = ancestors.get(node.id)!;
    const own = instances.byRecord.get(node.resourceId);
    if (!own) continue;
    // The recorded instances that the node can delete.
    const deleted = own.filter(({ generation }) =>
      node.kind === "replace-delete" || !node.retiredOnly
        ? true
        : node.instance
          ? node.instance.generation === generation
          : true,
    );
    /** Whether `user` is deleted, or moved, before the node. */
    const gone = (user: RecordedInstance, used: RecordedInstance) => {
      const { recordId: id, generation } = user;
      const whole = applyNodeId("del-for", id, { replaced: y });
      const at = byId.get(whole);
      if (at && !at.retiredOnly && before.has(whole)) return true;
      const retired = applyNodeId("del-for", id, {
        replaced: y,
        instance: { generation },
      });
      if (generation !== "current") {
        return (
          before.has(retired) ||
          // Without instances, the node deletes every retired one.
          Boolean(at?.retiredOnly && !at.instance && before.has(whole))
        );
      }
      const resource = resourceById.get(id);
      if (!resource) return false;
      // A node that deletes only a retired instance acts on the instance
      // that was current only once an apply has retired it. Its users in
      // code use the replacement.
      const keeps =
        resource.getDependencies().some((d) => d.id === used.recordId) &&
        used.generation === "current" &&
        !(node.kind === "del-for" && node.retiredOnly);
      return (
        !keeps &&
        (before.has(applyNodeId("full", id)) ||
          (before.has(applyNodeId("apply", id)) && !placeholders.has(id))) &&
        // A create-first replace by that apply leaves it retired.
        (!at || before.has(whole) || node.id === whole)
      );
    };
    for (const used of deleted) {
      for (const user of instances.all) {
        if (!instances.blocks(user, used) || gone(user, used)) continue;
        out.push({ node: node.id, user: user.id });
      }
    }
  }
  return out;
}
