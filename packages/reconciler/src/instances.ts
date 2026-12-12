/**
 * The instances that state records: the current instance of each record and
 * its retired instances. An edge of an instance names the resource it
 * depends on and, when it is known, the instance of that resource.
 *
 * An instance is identified by the hash of its primary key. The hash comes
 * from the output that its record already holds, so a record written before
 * instance edges were recorded has identified instances, and only its edges
 * are unknown.
 */
import { createHash } from "node:crypto";
import {
  declareDetached,
  isCredentialSource,
  type BaseResource,
  type ResourceClass,
} from "@notation/resource";
import type { StateNode } from "@notation/state";
import { sortedJson } from "@notation/utils";
import { createBlocksDelete } from "./delete-cascade";
import { getDependencyIds } from "./plan";
import { resolveRecordClass, type ResourceRegistry } from "./resource-registry";

/** EXPERIMENT: how an edge finds its instance, and the two smaller rules. */
export const instanceExperiment = {
  edges: (process.env.INSTANCE_EDGES ?? "keys") as "record" | "time" | "keys",
  skipCreateFirst: process.env.SKIP_CREATE_FIRST !== "0",
  placeholderRule: process.env.PLACEHOLDER_RULE !== "0",
};

export type InstanceEdges = Record<string, string>;

export type RecordedInstance = {
  /** Unique among all instances. */
  id: string;
  recordId: string;
  /** The hash of the key. Absent when the key is not known. */
  key?: string;
  /** The index in the record's list, or "current". */
  generation: number | "current";
  edges: readonly string[];
  instances: InstanceEdges | undefined;
  /** When the instance was last written, for "current". */
  writtenAt?: string;
  retiredAt?: string;
};

/** The hash of the primary key in `output`, if every field of it is set. */
export function instanceKey(
  resource: BaseResource,
  output: Record<string, unknown> | null | undefined,
): string | undefined {
  if (!output) return undefined;
  const key = resource.keyOf(output) as Record<string, unknown>;
  const values = Object.values(key);
  if (values.length === 0 || values.some((value) => value === undefined)) {
    return undefined;
  }
  return createHash("sha256")
    .update(sortedJson.encode(key as any))
    .digest("hex")
    .slice(0, 16);
}

/**
 * The instance of each dependency whose outputs `resource` takes now, by the
 * ID of the dependency. A dependency with no known key, and a source, is
 * left out.
 */
export function currentInstances(
  resource: BaseResource,
  dependencies: BaseResource[] = resource.getDependencies(),
): InstanceEdges {
  const entries = dependencies.flatMap((dependency) => {
    if (dependency === resource || isCredentialSource(dependency)) return [];
    const key = instanceKey(dependency, dependency.output as any);
    return key ? [[dependency.id, key] as const] : [];
  });
  return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)));
}

export type InstanceGraph = {
  byRecord: Map<string, RecordedInstance[]>;
  all: RecordedInstance[];
  /** Whether `user` can use `used`: it does, or its edge is not known. */
  uses(user: RecordedInstance, used: RecordedInstance): boolean;
  /** `uses`, and the type of `user` blocks the delete of that of `used`. */
  blocks(user: RecordedInstance, used: RecordedInstance): boolean;
  blocksType(userRecord: string, usedRecord: string): boolean;
};

export function instanceGraph(
  records: StateNode[],
  registry: ResourceRegistry,
  resourceById: ReadonlyMap<string, BaseResource>,
): InstanceGraph {
  const blocksDelete = createBlocksDelete(records, registry);
  const byRecord = new Map<string, RecordedInstance[]>();
  for (const node of records) {
    const Class = resolveRecordClass(registry, node) as
      | ResourceClass<any, any, any>
      | undefined;
    const keyed = Class
      ? (declareDetached(
          () => new Class(node.id, { config: node.config }) as BaseResource,
        ) as BaseResource)
      : undefined;
    const code = resourceById.get(node.id);
    const common = (generation: number | "current", output: any) => ({
      id: JSON.stringify([node.id, generation]),
      recordId: node.id,
      generation,
      key: keyed && instanceKey(keyed, output),
    });
    byRecord.set(node.id, [
      ...(node.retired ?? []).map((instance, index) => ({
        ...common(index, instance.output),
        edges: instance.dependsOn,
        instances: instance.dependsOnInstances as InstanceEdges | undefined,
        retiredAt: instance.retiredAt,
      })),
      {
        ...common("current", node.output),
        edges: node.dependsOn ?? (code ? getDependencyIds(code) : []),
        instances: node.dependsOnInstances as InstanceEdges | undefined,
        writtenAt: node.lastOperationAt,
      },
    ]);
  }
  const uses = (user: RecordedInstance, used: RecordedInstance) => {
    if (!user.edges.includes(used.recordId)) return false;
    const { edges: mode } = instanceExperiment;
    if (mode === "record") return true;
    const candidates = byRecord.get(used.recordId)!;
    if (candidates.length === 1) return true;
    if (mode === "time") return usesByTime(user, used, candidates);
    const key = user.instances?.[used.recordId];
    // An edge to an instance that the record does not list, or to one whose
    // key is not known, can be an edge to any of them.
    if (!key || !candidates.some((other) => other.key === key)) return true;
    return used.key === key || used.key === undefined;
  };
  return {
    byRecord,
    all: [...byRecord.values()].flat(),
    uses,
    blocksType: blocksDelete,
    blocks: (user, used) =>
      user.recordId !== used.recordId &&
      blocksDelete(user.recordId, used.recordId) &&
      uses(user, used),
  };
}

/**
 * By time: an instance that was last written at T uses the instance that was
 * current at T. A retired instance does not say when it was last written,
 * only when it was retired, so it can use any instance that was current at
 * some time before that.
 */
function usesByTime(
  user: RecordedInstance,
  used: RecordedInstance,
  candidates: RecordedInstance[],
): boolean {
  const at = candidates.indexOf(used);
  const startedAt = at === 0 ? "" : (candidates[at - 1]!.retiredAt ?? "");
  const endedAt = used.retiredAt;
  if (user.retiredAt !== undefined) return startedAt < user.retiredAt;
  const { writtenAt } = user;
  if (writtenAt === undefined) return true;
  return startedAt <= writtenAt && (endedAt === undefined || writtenAt < endedAt);
}
