// Checking level: untested
import { resource } from "@notation/resource";
import type { DescribeDBSnapshotsOutput } from "@notation/blueprints-aws-rds";
import * as v from "valibot";
import { databaseName } from "src/resources/utils/database/names";
import { tagList } from "src/resources/utils/tags";
import { rdsClient } from "./client";
import { RDSOptionGroup } from "./rds-option-group";
import {
  assertSource,
  createSnapshot,
  deleteSnapshot,
  fixedParam,
  nameParam,
  readSnapshot,
  rejectSnapshotChange,
  snapshotSettings,
  updateSnapshot,
  type SnapshotCalls,
  type SnapshotSettings,
} from "./snapshot";

export type RDSDBSnapshotKey = { DBSnapshotIdentifier: string };

export type RDSDBSnapshotUpdateParams = SnapshotSettings;

export type RDSDBSnapshotCreateParams = RDSDBSnapshotKey & {
  DBInstanceIdentifier?: string;
  SourceDBSnapshotIdentifier?: string;
  KmsKeyId?: string;
  OptionGroupName?: string;
} & RDSDBSnapshotUpdateParams;

export type RDSDBSnapshotSchema = {
  Key: RDSDBSnapshotKey;
  CreateParams: RDSDBSnapshotCreateParams;
  UpdateParams: RDSDBSnapshotUpdateParams;
  ReadResult: { DBSnapshotArn: string; SnapshotCreateTime: string };
};

const rdsdbSnapshot = resource<RDSDBSnapshotSchema>({
  type: "aws/rds/RDSDBSnapshot",
  provider: "@notation/aws/resources/rds",
  deletes: "the backup in the snapshot",
  requireCreateResult: true,
  untested: true,
  // RDS doesn't delete an option group that a manual snapshot uses.
  blocksDeleteOf: [RDSOptionGroup.type],
});

const rdsdbSnapshotSchema = rdsdbSnapshot.defineSchema({
  DBSnapshotIdentifier: nameParam("DBSnapshotIdentifier", databaseName(255)),
  /** The DB instance to back up. Set this or `SourceDBSnapshotIdentifier`. */
  DBInstanceIdentifier: fixedParam("DBInstanceIdentifier"),
  /**
   * The snapshot to copy. A snapshot of another Region or account needs its
   * ARN.
   */
  SourceDBSnapshotIdentifier: fixedParam("SourceDBSnapshotIdentifier"),
  /** The KMS key that encrypts a copy. */
  KmsKeyId: fixedParam("KmsKeyId"),
  /** The option group of a copy. */
  OptionGroupName: fixedParam("OptionGroupName"),
  ...snapshotSettings,
  DBSnapshotArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

type LiveSnapshot = NonNullable<
  DescribeDBSnapshotsOutput["DBSnapshots"]
>[number];

const calls: SnapshotCalls = {
  kind: "RDSDBSnapshot",
  describe: async (DBSnapshotIdentifier) => {
    const { DBSnapshots } = await rdsClient().describeDBSnapshots({
      DBSnapshotIdentifier,
    });
    return DBSnapshots?.filter(
      (entry) => entry.DBSnapshotIdentifier === DBSnapshotIdentifier,
    );
  },
  arnOf: (live: LiveSnapshot) => live.DBSnapshotArn,
  attributes: async (DBSnapshotIdentifier) =>
    (await rdsClient().describeDBSnapshotAttributes({ DBSnapshotIdentifier }))
      .DBSnapshotAttributesResult.DBSnapshotAttributes,
  share: (DBSnapshotIdentifier, change) =>
    rdsClient().modifyDBSnapshotAttribute({
      DBSnapshotIdentifier,
      AttributeName: "restore",
      ...change,
    }),
  delete: (DBSnapshotIdentifier) =>
    rdsClient().deleteDBSnapshot({ DBSnapshotIdentifier }),
};

/**
 * Untested. Replacement is disabled. A backup of a DB instance, or a copy of
 * one. Create fails if a snapshot has the name. Deploy and destroy delete the
 * snapshot only if `AllowDeletion` is `true`.
 *
 * Deploy can't upgrade the engine version of a snapshot, make it public, or
 * store it in a Dedicated Local Zone or on an Outpost.
 *
 * Follows the blueprint `aws/rds/db-snapshot` at version 1.1.0.
 */
export const RDSDBSnapshot = rdsdbSnapshotSchema.defineOperations({
  create: (params, context) => {
    const name = params.DBSnapshotIdentifier;
    const Tags = tagList(params.Tags, "Key", "Value");
    const { DBInstanceIdentifier, SourceDBSnapshotIdentifier } = params;
    return createSnapshot(calls, name, params, context, {
      send: () =>
        SourceDBSnapshotIdentifier
          ? rdsClient().copyDBSnapshot({
              SourceDBSnapshotIdentifier,
              TargetDBSnapshotIdentifier: name,
              KmsKeyId: params.KmsKeyId,
              OptionGroupName: params.OptionGroupName,
              Tags,
            })
          : rdsClient().createDBSnapshot({
              DBSnapshotIdentifier: name,
              DBInstanceIdentifier: DBInstanceIdentifier!,
              Tags,
            }),
      busy: SourceDBSnapshotIdentifier ? undefined : "InvalidDBInstanceState",
    });
  },

  read: async ({ DBSnapshotIdentifier }, context, params) => {
    const { live, settings } = await readSnapshot<LiveSnapshot>(
      calls,
      DBSnapshotIdentifier,
      context,
      params,
    );
    return {
      DBSnapshotIdentifier,
      ...settings,
      DBSnapshotArn: live.DBSnapshotArn,
    };
  },

  update: ({ DBSnapshotIdentifier }, patch, params, state) =>
    updateSnapshot(
      calls,
      DBSnapshotIdentifier,
      patch,
      params,
      state.SnapshotCreateTime,
    ),

  delete: ({ DBSnapshotIdentifier }, state, context) =>
    deleteSnapshot(calls, DBSnapshotIdentifier, state, context),

  rejectChange: rejectSnapshotChange,

  deriveParams: ({ config }) => {
    assertSource(config, "DBInstanceIdentifier", "SourceDBSnapshotIdentifier", [
      "KmsKeyId",
      "OptionGroupName",
    ]);
    return {};
  },
});

export type RDSDBSnapshotInstance = InstanceType<typeof RDSDBSnapshot>;
