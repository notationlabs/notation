// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeGlobalTableOutput } from "@notation/blueprints-aws-dynamodb";
import { dynamoDbClient } from "src/resources/utils/aws-clients";
import { change, orMissing, readOrMissing } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { listOf, tableName } from "./shared";
import { Table } from "./table";

export type DynamoDBGlobalTableReplica = { RegionName: string };

export type DynamoDBGlobalTableKey = { GlobalTableName: string };

export type DynamoDBGlobalTableUpdateParams = {
  ReplicationGroup: DynamoDBGlobalTableReplica[];
};

export type DynamoDBGlobalTableSchema = {
  Key: DynamoDBGlobalTableKey;
  CreateParams: DynamoDBGlobalTableKey & DynamoDBGlobalTableUpdateParams;
  UpdateParams: DynamoDBGlobalTableUpdateParams;
  ReadResult: { GlobalTableArn: string };
};

const dynamoDBGlobalTable = resource<DynamoDBGlobalTableSchema>({
  type: "aws/dynamodb/DynamoDBGlobalTable",
  provider: "@notation/aws/resources",
  deletes: "replicas and the items in them",
  untested: true,
  requireCreateResult: true,
  // The blueprint doesn't say how soon a read finds a new global table.
  readLagsCreate: true,
  // The items of a replica are lost with its table.
  blocksDeleteOf: [Table.type],
});

const dynamoDBGlobalTableSchema = dynamoDBGlobalTable.defineSchema({
  /** The name of the table, which is the same in every region. */
  GlobalTableName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: tableName,
    rejectReplace: () =>
      "GlobalTableName can't change, because its replicas hold the items. Set it back, and declare another global table with its own ID.",
  },
  /**
   * The regions that have a replica. Deploy adds replicas, but removes none.
   * You can drop a region once you have removed its replica yourself.
   */
  ReplicationGroup: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.array(
        v.strictObject({
          RegionName: v.pipe(
            v.string(),
            v.regex(
              /^[a-z]{2,}(-[a-z]+)+-\d+$/,
              "Expected a region, such as eu-west-1",
            ),
          ),
        }),
      ),
      v.minLength(1),
      v.check(
        (replicas) =>
          new Set(replicas.map(({ RegionName }) => RegionName)).size ===
          replicas.length,
        "Expected each region once",
      ),
    ),
  },
  GlobalTableArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

/**
 * Untested. Replacement is disabled. A global table of the legacy version
 * 2017.11.29, which makes tables with one name in several regions replicate to
 * each other. AWS refuses this version in some accounts.
 *
 * Deploy never removes a replica, because AWS's documentation disagrees on
 * whether its items survive. So it also refuses to delete a global table that
 * has replicas.
 *
 * Follows the blueprint `aws/dynamodb/global-table` at version 1.1.1.
 */
export const DynamoDBGlobalTable = dynamoDBGlobalTableSchema.defineOperations({
  create: async ({ GlobalTableName, ReplicationGroup }) => {
    if (await orMissing(describe(GlobalTableName))) {
      throw new Error(takenMessage(GlobalTableName));
    }
    const dynamodb = dynamoDbClient();
    try {
      await dynamodb.createGlobalTable({ GlobalTableName, ReplicationGroup });
    } catch (error) {
      const known = matchError(error, dynamodb.createGlobalTable);
      // A plain error, because deploy takes over a resource that is reported
      // as existing.
      if (known?.kind === "already exists") {
        throw new Error(takenMessage(GlobalTableName), { cause: error });
      }
      if (isUnsupportedVersion(error)) throw unsupported(error);
      throw mapToStandardCreateError(error, { known });
    }
  },

  // A region that someone else added is left out, because deploy couldn't
  // remove it.
  read: async ({ GlobalTableName }, context, params) => {
    const live = await describe(GlobalTableName);
    const wanted = params && listOf(params.ReplicationGroup);
    checkReplicas(live, wanted, context);
    if (live.GlobalTableStatus === "DELETING") throw notFound();
    const regions = regionsOf(live);
    const found = (wanted ?? regions.map((RegionName) => ({ RegionName })))
      .map(({ RegionName }) => RegionName)
      .filter((name) => regions.includes(name));
    return {
      GlobalTableName,
      GlobalTableArn: live.GlobalTableArn,
      ReplicationGroup: found.map((RegionName) => ({ RegionName })),
    };
  },

  // Only ever adds replicas. This refuses to drop a region, and not
  // `rejectChange`, which can't see whether the replica still exists.
  update: async (
    { GlobalTableName },
    _patch,
    { ReplicationGroup },
    state,
    context,
  ) =>
    keepContext(context, async () => {
      const live = await describe(GlobalTableName);
      checkDropped(
        live,
        listOf(state.ReplicationGroup)
          .map(({ RegionName }) => RegionName)
          .filter(
            (name) =>
              !ReplicationGroup.some(({ RegionName }) => RegionName === name),
          ),
        context,
      );
      checkReplicas(live, ReplicationGroup, context);
      const regions = regionsOf(live);
      const missing = ReplicationGroup.filter(
        ({ RegionName }) => !regions.includes(RegionName),
      );
      if (missing.length === 0) return;
      if (!context?.sent) {
        try {
          await change(() =>
            dynamoDbClient().updateGlobalTable({
              GlobalTableName,
              ReplicaUpdates: missing.map(({ RegionName }) => ({
                Create: { RegionName },
              })),
            }),
          );
        } catch (error) {
          throw isUnsupportedVersion(error) ? unsupported(error) : error;
        }
      }
      throw waiting(
        `DynamoDB to add the replicas of ${GlobalTableName}`,
        context,
        { sent: true },
      );
    }),

  delete: async ({ GlobalTableName }, _state, context) => {
    const live = await orMissing(describe(GlobalTableName));
    if (!live) return;
    checkState(
      `the global table ${GlobalTableName}`,
      live.GlobalTableStatus,
      { changing: ["CREATING", "DELETING"], failed: [] },
      context,
    );
    const regions = regionsOf(live);
    if (regions.length === 0) return;
    throw new ResourceDeletionRefusedError(
      `The global table ${GlobalTableName} has replicas in ${regions.join(", ")}. DynamoDB has no call that deletes a global table, and AWS's documentation disagrees on whether a table keeps its items when it stops being a replica. So Notation doesn't remove replicas. Back up the items that you need, and remove the replicas yourself. Then try again.`,
    );
  },
});

export type DynamoDBGlobalTableInstance = InstanceType<
  typeof DynamoDBGlobalTable
>;

type LiveGlobalTable = DescribeGlobalTableOutput["GlobalTableDescription"];

const takenMessage = (name: string) =>
  `A global table named ${name} already exists, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, leave the global table out of your code. Don't remove its replicas, unless you don't need their items.`;

const notFound = () =>
  new ResourceNotFoundError("DynamoDBGlobalTable was not found");

const isUnsupportedVersion = (error: unknown) =>
  error instanceof Error &&
  error.message.includes("version 2017.11.29 is not supported");

const unsupported = (cause: unknown) =>
  new Error(
    "AWS doesn't let this account use global tables of version 2017.11.29. Use a global table of version 2019.11.21, which you set up with UpdateTable and its ReplicaUpdates. Notation has no resource for it.",
    { cause },
  );

const describe = async (GlobalTableName: string): Promise<LiveGlobalTable> =>
  (
    await readOrMissing("DynamoDBGlobalTable", () =>
      dynamoDbClient().describeGlobalTable({ GlobalTableName }),
    )
  ).GlobalTableDescription;

const regionsOf = (live: LiveGlobalTable): string[] =>
  (live.ReplicationGroup ?? []).flatMap(({ RegionName }) => RegionName ?? []);

/**
 * Refuses to drop a region from the config while it has a replica, and waits
 * if someone is removing that replica.
 */
function checkDropped(
  live: LiveGlobalTable,
  dropped: readonly string[],
  context: Parameters<typeof waiting>[1],
): void {
  const left = (live.ReplicationGroup ?? []).filter(
    ({ RegionName }) => RegionName && dropped.includes(RegionName),
  );
  const names = (replicas: typeof left) =>
    replicas.map(({ RegionName }) => RegionName).join(", ");
  const kept = left.filter(({ ReplicaStatus }) => ReplicaStatus !== "DELETING");
  if (kept.length > 0) {
    throw new Error(
      `Notation doesn't remove the replica in ${names(kept)}, because AWS's documentation disagrees on whether its items survive. Put the region back in ReplicationGroup. Or back up the items that you need, remove the replica yourself, and deploy again.`,
    );
  }
  if (left.length > 0) {
    throw waiting(
      `DynamoDB to remove the replica in ${names(left)} of ${live.GlobalTableName}`,
      context,
    );
  }
}

/** Waits while DynamoDB changes the global table or a replica of config. */
function checkReplicas(
  live: LiveGlobalTable,
  wanted: readonly DynamoDBGlobalTableReplica[] | undefined,
  context: Parameters<typeof waiting>[1],
): void {
  const table = `the global table ${live.GlobalTableName}`;
  checkState(
    table,
    live.GlobalTableStatus,
    { changing: ["CREATING", "UPDATING"], failed: [] },
    context,
  );
  for (const { RegionName, ReplicaStatus } of live.ReplicationGroup ?? []) {
    if (wanted && !wanted.some((entry) => entry.RegionName === RegionName)) {
      continue;
    }
    checkState(
      `the replica in ${RegionName} of ${table}`,
      ReplicaStatus,
      {
        changing: ["CREATING", "UPDATING", "DELETING"],
        failed: ["CREATION_FAILED"],
      },
      context,
    );
  }
}
