// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  containsUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  type ResourceOperationContext,
} from "@notation/resource";
import type { GetKeyspaceOutput } from "@notation/blueprints-aws-keyspaces";
import { region } from "src/resources/config";
import { orMissing } from "src/resources/utils/calls";
import { tagTarget, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { waitingLong } from "src/resources/utils/wait-long";
import { keyspacesClient } from "./client";
import {
  calls,
  create,
  keyspacesName,
  keyspacesTags,
  liveTags,
  regionName,
  updateTags,
} from "./shared";

type Replication =
  | { replicationStrategy: "SINGLE_REGION" }
  | { replicationStrategy: "MULTI_REGION"; regionList: string[] };

export type KeyspacesKeyspaceKey = { KeyspaceName: string };

export type KeyspacesKeyspaceUpdateParams = {
  ReplicationSpecification?: Replication;
  Tags?: Tags;
};

export type KeyspacesKeyspaceSchema = {
  Key: KeyspacesKeyspaceKey;
  CreateParams: KeyspacesKeyspaceKey & KeyspacesKeyspaceUpdateParams;
  UpdateParams: KeyspacesKeyspaceUpdateParams;
  ReadResult: { ResourceArn: string };
};

const keyspacesKeyspace = resource<KeyspacesKeyspaceSchema>({
  type: "aws/keyspaces/KeyspacesKeyspace",
  provider: "@notation/aws/resources/keyspaces",
  deletes: "tables and their rows",
  untested: true,
  requireCreateResult: true,
  // Keyspaces creates a keyspace after the call has returned.
  readLagsCreate: true,
});

const keyspacesKeyspaceSchema = keyspacesKeyspace.defineSchema({
  KeyspaceName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: keyspacesName,
  },
  /**
   * The Regions that have a copy of the keyspace. Deploy can add a Region, but
   * not remove one. Keyspaces makes a keyspace in one Region by default.
   */
  ReplicationSpecification: {
    propertyType: "param",
    presence: "optional",
    value: v.variant("replicationStrategy", [
      v.strictObject({ replicationStrategy: v.literal("SINGLE_REGION") }),
      v.strictObject({
        replicationStrategy: v.literal("MULTI_REGION"),
        /** All Regions, with the one that you deploy to. */
        regionList: v.pipe(
          v.array(regionName),
          v.minLength(2),
          v.check(
            (list) => new Set(list).size === list.length,
            "Expected each Region once",
          ),
        ),
      }),
    ]),
  },
  /** Deploy removes a tag that isn't here. */
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.pipe(v.string(), v.minLength(1))),
    default: {},
  },
  ResourceArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

/**
 * Untested. Replacement is disabled. A keyspace of Amazon Keyspaces, which
 * holds tables and types. Create fails when the keyspace exists, and deploy
 * doesn't take it over. Delete is refused while the keyspace has tables.
 *
 * Follows the blueprint `aws/keyspaces/keyspace` at version 1.0.0.
 */
export const KeyspacesKeyspace = keyspacesKeyspaceSchema.defineOperations({
  create: async ({ KeyspaceName, ReplicationSpecification, Tags }) => {
    checkRegion(ReplicationSpecification);
    await create(
      () =>
        keyspacesClient().createKeyspace({
          keyspaceName: KeyspaceName,
          replicationSpecification: ReplicationSpecification,
          tags: keyspacesTags(Tags),
        }),
      `Keyspaces already has a keyspace ${KeyspaceName}, or is still deleting it. Notation can't confirm that this deployment created it. Choose another name. If an earlier deploy was interrupted and made this keyspace, delete it and deploy again.`,
    );
  },

  // The read waits for a new keyspace, and not the create, so that a deploy
  // that stops meanwhile has already recorded it.
  read: async ({ KeyspaceName }, context, params) => {
    const live = await readKeyspace(KeyspaceName);
    checkKeyspace(live, context);
    const ResourceArn = tagTarget(live.resourceArn, "resourceArn");
    return {
      KeyspaceName,
      ...(params?.ReplicationSpecification && {
        ReplicationSpecification: observed(
          live,
          params.ReplicationSpecification,
        ),
      }),
      Tags: await liveTags(ResourceArn),
      ResourceArn,
    };
  },

  update: async ({ KeyspaceName }, patch, params, _state, context) =>
    keepContext(context, async () => {
      const live = await readKeyspace(KeyspaceName);
      checkKeyspace(live, context);
      const wanted = params.ReplicationSpecification;
      if ("ReplicationSpecification" in patch && wanted) {
        checkRegion(wanted);
        const regions = regionsOf(live);
        const list = listOf(wanted);
        const kept = regions.filter((name) => !list.includes(name));
        if (
          (regions.length > 1 || live.replicationStrategy === "MULTI_REGION") &&
          (wanted.replicationStrategy === "SINGLE_REGION" || kept.length > 0)
        ) {
          throw new Error(
            `The keyspace ${KeyspaceName} is in ${regions.join(", ")}, and deploy can't remove a Region. Set ReplicationSpecification to all of them.`,
          );
        }
        const missing = list.filter((name) => !regions.includes(name));
        const adding = context?.adding;
        if (typeof adding === "string" && missing.includes(adding)) {
          throw waitingLong(
            `Keyspaces to add ${adding} to the keyspace ${KeyspaceName}`,
            context,
          );
        }
        // AWS only describes how to add one Region.
        const next = missing[0];
        if (next !== undefined) {
          await calls.change(() =>
            keyspacesClient().updateKeyspace({
              keyspaceName: KeyspaceName,
              replicationSpecification: {
                replicationStrategy: "MULTI_REGION",
                regionList: [...regions, next],
              },
            }),
          );
          throw waitingLong(
            `Keyspaces to add ${next} to the keyspace ${KeyspaceName}`,
            context,
            { adding: next },
          );
        }
      }
      if ("Tags" in patch) {
        const arn = tagTarget(live.resourceArn, "resourceArn");
        await updateTags(arn, params.Tags);
      }
    }),

  delete: async ({ KeyspaceName }, _state, context) =>
    keepContext(context, async () => {
      const live = await orMissing(readKeyspace(KeyspaceName));
      if (!live) return;
      if (context?.deleting) {
        throw waiting(
          `Keyspaces to delete the keyspace ${KeyspaceName}`,
          context,
        );
      }
      checkKeyspace(live, context);
      // The call deletes the tables too, also those that deploy didn't make.
      const tables = await tablesOf(KeyspaceName);
      if (tables.length > 0) {
        const reads = Number(context?.reads ?? 0);
        if (reads < STALE_READS) {
          throw waiting(
            `the tables of the keyspace ${KeyspaceName} to be gone`,
            context,
            { reads: reads + 1 },
          );
        }
        throw new ResourceDeletionRefusedError(
          `Deploy doesn't delete the keyspace ${KeyspaceName}, because that would also delete its tables ${tables.join(", ")} and their rows. Delete the tables first, then try again.`,
        );
      }
      await calls.remove(
        () => keyspacesClient().deleteKeyspace({ keyspaceName: KeyspaceName }),
        `Wait until Keyspaces has finished other changes of the keyspace ${KeyspaceName}, then try again.`,
      );
      throw waiting(
        `Keyspaces to delete the keyspace ${KeyspaceName}`,
        context,
        { deleting: true },
      );
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this KeyspacesKeyspace would delete its tables and their rows.";
    }
    const before = previous.ReplicationSpecification;
    const after = desired?.ReplicationSpecification;
    if (!before || !after || isUnknownAfterApply(before)) return undefined;
    if (containsUnknownAfterApply([before, after])) return undefined;
    if (before.replicationStrategy === "SINGLE_REGION") return undefined;
    const list = listOf(after);
    const removed = before.regionList.filter((name) => !list.includes(name));
    return removed.length > 0
      ? `Deploy can't remove the Region ${removed.join(", ")} from a keyspace. Put it back in ReplicationSpecification.`
      : undefined;
  },
});

export type KeyspacesKeyspaceInstance = InstanceType<typeof KeyspacesKeyspace>;

/** How often a list can still have a table that is gone. */
const STALE_READS = 3;

const readKeyspace = (keyspaceName: string) =>
  calls.read<Partial<GetKeyspaceOutput>>("KeyspacesKeyspace", () =>
    keyspacesClient().getKeyspace({ keyspaceName }),
  );

/** Waits while a Region creates, changes or deletes the keyspace. */
function checkKeyspace(
  live: Partial<GetKeyspaceOutput>,
  context: ResourceOperationContext | undefined,
): void {
  const busy = live.replicationGroupStatuses?.find(
    ({ keyspaceStatus }) => keyspaceStatus && keyspaceStatus !== "ACTIVE",
  );
  if (!busy) return;
  throw waitingLong(
    `the keyspace ${live.keyspaceName}, which is ${busy.keyspaceStatus} in ${busy.region}`,
    context,
  );
}

/** A keyspace in one Region can have no list, and is then in this one. */
const regionsOf = ({ replicationRegions }: Partial<GetKeyspaceOutput>) =>
  replicationRegions?.length ? replicationRegions : [region()];

const listOf = (replication: Replication) =>
  replication.replicationStrategy === "MULTI_REGION"
    ? replication.regionList
    : [region()];

function checkRegion(replication: Replication | undefined): void {
  if (!replication || listOf(replication).includes(region())) return;
  throw new Error(
    `The regionList of a keyspace must have ${region()}, the Region that you deploy to.`,
  );
}

/** Returns the Regions in the order of the config, if they are the same. */
function observed(
  live: Partial<GetKeyspaceOutput>,
  wanted: Replication,
): Replication {
  if (live.replicationStrategy !== "MULTI_REGION") {
    return { replicationStrategy: "SINGLE_REGION" };
  }
  const regions = regionsOf(live);
  const list = listOf(wanted);
  const same =
    regions.length === list.length &&
    regions.every((name) => list.includes(name));
  return {
    replicationStrategy: "MULTI_REGION",
    regionList: same ? list : regions,
  };
}

async function tablesOf(keyspaceName: string): Promise<string[]> {
  const names: string[] = [];
  const tokens = new Set<string>();
  let nextToken: string | undefined;
  do {
    const page = await calls.change(() =>
      keyspacesClient().listTables({ keyspaceName, nextToken }),
    );
    names.push(...(page.tables ?? []).map(({ tableName }) => tableName));
    nextToken = page.nextToken || undefined;
    if (nextToken && tokens.has(nextToken)) {
      throw new Error("The list of tables returned the same page again");
    }
    if (nextToken) tokens.add(nextToken);
  } while (nextToken);
  return names;
}
