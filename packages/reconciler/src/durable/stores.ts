import type { DurableValue } from "@notation/resource";
import type { StateNode } from "@notation/state";
import * as v from "valibot";
import type { PersistedResourceState } from "../operations";
import { defineStore, type StoreSnapshot } from "./sdk";

// Store names are persisted identifiers, like the step keys mapped in
// index.ts: renaming one orphans every record stored under the old name.
// Notation-owned store names carry the "notation/" prefix, because an
// application may share a store client with these workflows.

// @notation/durable checks every value it records when it encodes the value, so this
// only gives the schema a durable output type.
const durableValue = v.custom<DurableValue>(() => true);
const durableRecord = v.record(v.string(), durableValue);

/**
 * `objectWithRest` because PersistedResourceState carries an index signature:
 * a driver may persist fields this schema does not name, and `v.object` would
 * strip them at the store boundary.
 */
const resourceRecordSchema = v.objectWithRest(
  {
    id: v.string(),
    type: v.string(),
    provider: v.string(),
    // Set on the record of a source only.
    kind: v.optional(v.literal("credential-source")),
    // null for a resource that is in no group.
    // `parents` lists the groups that contain it, from the outermost.
    group: v.nullable(
      v.object({
        type: v.string(),
        id: v.string(),
        parents: v.array(v.object({ type: v.string(), id: v.string() })),
      }),
    ),
    config: durableRecord,
    params: durableRecord,
    output: durableRecord,
    // Optional, because a record written before edges were recorded has none.
    dependsOn: v.optional(v.array(v.string())),
    recentUpdates: v.optional(
      v.record(
        v.string(),
        v.object({ at: v.number(), previous: durableValue }),
      ),
    ),
    pendingUpdate: v.optional(
      v.object({
        dependsOn: v.array(v.string()),
        fields: v.array(v.string()),
        deletes: v.optional(v.union([v.string(), v.literal(false)])),
      }),
    ),
    pendingDelete: v.optional(v.boolean()),
    needsRead: v.optional(v.boolean()),
    hasObservedParams: v.optional(v.boolean()),
    // Only the operations that leave a record behind: delete removes the
    // store, and drift repair persists as "update". "creating" is written
    // before a create is attempted.
    lastOperation: v.picklist(["creating", "create", "update"]),
    lastOperationAt: v.string(),
    // Optional, because a record with no retired instances leaves it out.
    // `objectWithRest` for the same reason as the record.
    retired: v.optional(
      v.array(
        v.objectWithRest(
          {
            config: durableRecord,
            params: durableRecord,
            output: durableRecord,
            dependsOn: v.array(v.string()),
            retiredAt: v.string(),
            mayLose: v.optional(v.union([v.string(), v.literal(false)])),
          },
          durableValue,
        ),
      ),
    ),
  },
  durableValue,
);

export type ResourceRecord = v.InferOutput<typeof resourceRecordSchema>;

/** A completed mutation builds a fresh record without the driver's fields. */
export function recordForWrite(
  previous: ResourceRecord | null,
  next: PersistedResourceState,
): PersistedResourceState {
  const record = { ...next };
  // An omitted list keeps the retired instances. An empty list clears them.
  record.retired ??= previous?.retired;
  if (!record.retired?.length) delete record.retired;
  if (!previous) return record;
  for (const name of Object.keys(previous)) {
    // The group object replaced these positional identifiers.
    if (name === "groupId" || name === "groupType") continue;
    if (
      !Object.hasOwn(resourceRecordSchema.entries, name) &&
      !Object.hasOwn(next, name)
    ) {
      record[name] = previous[name];
    }
  }
  return record;
}

/**
 * Every store operation creates a missing store from `initial`, including a
 * read from outside a workflow. A `null` state means the resource has no
 * record, so a read that creates the store records nothing.
 */
export const resourceStateStore = defineStore(
  "notation/resource-state-v2",
  v.nullable(resourceRecordSchema),
  { initial: () => null },
);

export const legacyResourceStore = defineStore(
  "notation/resource-state",
  v.nullable(resourceRecordSchema),
  { initial: () => null },
);

// The old CLI lists this store along with the records and refuses a record
// without a provider before it runs the plan or deploy.
export const idFormatStore = defineStore(
  legacyResourceStore.name,
  v.nullable(
    v.object({
      id: v.literal("Notation state v2 (upgrade the CLI)"),
      format: v.literal(2),
      phase: v.picklist(["copying", "cleaning", "ready"]),
    }),
  ),
  { initial: () => null },
);

const leaseSchema = v.object({
  executionId: v.string(),
  expiresAt: v.number(),
});

// An old deploy can already be waiting when we upgrade. Without a holder
// field its lease check fails before it can acquire the deployment.
export const deploymentHoldStore = defineStore(
  "notation/deployment-hold",
  v.union([
    v.object({ version: v.literal(2), lease: v.nullable(leaseSchema) }),
    v.object({ holder: v.nullable(v.union([leaseSchema, v.string()])) }),
  ]),
  { initial: () => ({ holder: null }) },
);

export function deploymentHolder(state: DeploymentHoldState) {
  if ("holder" in state) return state.holder;
  if (state.version !== 2)
    throw new Error("Unsupported deployment hold version");
  return state.lease;
}

/**
 * The last execution whose apply graph finished in a deployment, and how
 * often it rotated a credential at each `obtain` scope, by step key prefix.
 */
export const appliedStore = defineStore(
  "notation/deployment-applied",
  v.object({
    executionId: v.nullable(v.string()),
    rotations: v.record(v.string(), v.number()),
  }),
  { initial: () => ({ executionId: null, rotations: {} }) },
);

/** The saved location for AWS instances without an ARN or queue URL. */
export const deploymentTargetStore = defineStore(
  "notation/deployment-target",
  v.object({
    aws: v.nullable(v.object({ accountId: v.string(), region: v.string() })),
  }),
  { initial: () => ({ aws: null }) },
);

// The schema validates exactly the record operations persist; drift between
// the two is a type error here. `dependsOn` is optional in the schema only,
// because a record written before edges were recorded has none.
({}) as ResourceRecord &
  Pick<PersistedResourceState, "dependsOn"> satisfies PersistedResourceState;
({}) as PersistedResourceState satisfies ResourceRecord;

export type DeploymentHoldState = v.InferOutput<
  typeof deploymentHoldStore.schema
>;

/**
 * A read of a resource record, carrying the identity a write is made against.
 * Its state is `null` when the resource has no record.
 */
export type ResourceSnapshot = StoreSnapshot<ResourceRecord | null> & {
  /** Set if the store still has the sensitive values that `state` hides. */
  unhidden?: true;
};

export function toStateNode(snapshot: ResourceSnapshot): StateNode | undefined {
  if (snapshot.state === null) return undefined;
  return { ...snapshot.state, version: snapshot.version };
}
