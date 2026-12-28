import { displayParams, type BaseResource } from "@notation/resource";
import type { StateNode } from "@notation/state";
import { orderDestroyUnits } from "./cycles";
import { createBlocksDelete } from "./delete-cascade";
import { keep, orderDeletes, sweepSteps, sweptRecords } from "./orphan-sweep";
import { buildDeleteGraph, unblockLoops } from "./delete-graph";
import {
  deletionLoss,
  type Plan,
  type PlanNode,
  getDependencyIds,
  possibleEdges,
  recordedEdges,
  retiredEdges,
} from "./plan";
import {
  resolveRecordClass,
  workflowRegistry,
  type ResourceRegistry,
} from "./resource-registry";

/** Review and execution use the same keep set, including dependencies of unknown classes. */
export function destruction(
  opts: { resources: BaseResource[]; registry?: ResourceRegistry },
  persisted: StateNode[],
) {
  const registry = workflowRegistry(opts);
  const resourceById = new Map(
    opts.resources.map((resource) => [resource.id, resource]),
  );
  const recordById = new Map(persisted.map((node) => [node.id, node]));

  const { swept, edgesById } = sweptRecords(
    persisted,
    new Set(resourceById.keys()),
  );
  for (const resource of opts.resources) {
    const record = recordById.get(resource.id);
    edgesById.set(resource.id, [
      ...getDependencyIds(resource),
      ...(record ? possibleEdges(record) : []),
      ...(edgesById.get(resource.id) ?? []),
    ]);
  }

  const warnings: { node: StateNode; keptDependencies: string[] }[] = [];
  const kept = new Set<string>();
  for (const node of persisted) {
    const resource = resourceById.get(node.id);
    if (!resource || resource.type === node.type) continue;
    if (resolveRecordClass(registry, node)) continue;
    const keptDependencies = keep(node, edgesById, kept);
    warnings.push({ node, keptDependencies });
  }
  const orphanSteps = sweepSteps(
    swept.filter((record) => record.orphan),
    registry,
    edgesById,
    kept,
  );
  for (const sweep of orphanSteps) {
    if (sweep.Resource) continue;
    warnings.push(sweep);
  }

  const units = orderDestroyUnits(opts.resources);
  const unitOf = new Map<string, string>();
  for (const unit of units) {
    const [first] = unit.members;
    for (const member of unit.members) unitOf.set(member.id, first!.id);
  }
  const order = [
    ...orphanSteps.flatMap((sweep) => (sweep.Resource ? [sweep.node.id] : [])),
    ...units.flatMap((unit) =>
      [...unit.members].reverse().map((member) => member.id),
    ),
  ];
  // The edges that state records. A record written before edges were
  // recorded takes the edges in code.
  const recordedById = new Map(
    persisted.map((node) => [
      node.id,
      [...recordedEdges(node, resourceById), ...retiredEdges(node)],
    ]),
  );
  const { ordered: deleted } = orderDeletes(
    order.filter((id) => recordById.has(id) && !kept.has(id)),
    edgesById,
    createBlocksDelete(persisted, registry),
    new Map(
      persisted.map((node) => [
        node.id,
        [
          ...possibleEdges(node),
          ...(node.retired ?? []).flatMap((instance) => instance.dependsOn),
        ],
      ]),
    ),
  );

  const nodes: PlanNode[] = [];
  for (const id of [
    ...deleted,
    ...persisted.filter((node) => kept.has(node.id)).map((node) => node.id),
  ]) {
    const node = recordById.get(id)!;
    const Resource = resolveRecordClass(registry, node);
    const group = resourceById.get(id)?.group ?? node.group;
    const add = (retiredIndex?: number) => {
      const retired =
        retiredIndex === undefined ? undefined : node.retired![retiredIndex]!;
      const copy = retired ?? node;
      nodes.push({
        id,
        type: node.type,
        decision: kept.has(id)
          ? "keep-orphan"
          : retired
            ? "delete-retired"
            : "delete-orphan",
        ...(retired ? { retiredIndex, retiredAt: retired.retiredAt } : {}),
        ...(group ? { group: { type: group.type, id: group.id } } : {}),
        dependsOn: copy.dependsOn ?? [],
        ...(Resource?.schema
          ? { params: displayParams(Resource.schema, copy.params) }
          : {}),
        ...(!kept.has(id)
          ? { deletes: deletionLoss(Resource, copy.params) }
          : {}),
      });
    };
    node.retired?.forEach((_, index) => add(index));
    add();
  }
  const plan: Plan = { createdAt: new Date().toISOString(), nodes };
  const graph = unblockLoops(
    buildDeleteGraph(deleted, edgesById, (id) => unitOf.get(id)),
    recordedById,
  );
  return { plan, graph, warnings, resourceById, recordById, registry };
}
