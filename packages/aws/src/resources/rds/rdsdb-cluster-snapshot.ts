// Checking level: untested
import { resource } from "@notation/resource";
import type { DescribeDBClusterSnapshotsOutput } from "@notation/blueprints-aws-rds";
import * as v from "valibot";
import { databaseName } from "src/resources/utils/database/names";
import { tagList } from "src/resources/utils/tags";
import { rdsClient } from "./client";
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

export type RDSDBClusterSnapshotKey = { DBClusterSnapshotIdentifier: string };

export type RDSDBClusterSnapshotUpdateParams = SnapshotSettings;

export type RDSDBClusterSnapshotCreateParams = RDSDBClusterSnapshotKey & {
  DBClusterIdentifier?: string;
  SourceDBClusterSnapshotIdentifier?: string;
  KmsKeyId?: string;
} & RDSDBClusterSnapshotUpdateParams;

export type RDSDBClusterSnapshotSchema = {
  Key: RDSDBClusterSnapshotKey;
  CreateParams: RDSDBClusterSnapshotCreateParams;
  UpdateParams: RDSDBClusterSnapshotUpdateParams;
  ReadResult: { DBClusterSnapshotArn: string; SnapshotCreateTime: string };
};

const rdsdbClusterSnapshot = resource<RDSDBClusterSnapshotSchema>({
  type: "aws/rds/RDSDBClusterSnapshot",
  provider: "@notation/aws/resources/rds",
  deletes: "the backup in the snapshot",
  requireCreateResult: true,
  untested: true,
});

const rdsdbClusterSnapshotSchema = rdsdbClusterSnapshot.defineSchema({
  DBClusterSnapshotIdentifier: nameParam(
    "DBClusterSnapshotIdentifier",
    databaseName(63),
  ),
  /**
   * The DB cluster to back up. Set this or
   * `SourceDBClusterSnapshotIdentifier`.
   */
  DBClusterIdentifier: fixedParam("DBClusterIdentifier"),
  /**
   * The cluster snapshot to copy. A snapshot of another Region or account
   * needs its ARN.
   */
  SourceDBClusterSnapshotIdentifier: fixedParam(
    "SourceDBClusterSnapshotIdentifier",
  ),
  /**
   * The KMS key of a copy. RDS refuses it if the source isn't encrypted.
   */
  KmsKeyId: fixedParam("KmsKeyId"),
  ...snapshotSettings,
  DBClusterSnapshotArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

type LiveSnapshot = NonNullable<
  DescribeDBClusterSnapshotsOutput["DBClusterSnapshots"]
>[number];

const calls: SnapshotCalls = {
  kind: "RDSDBClusterSnapshot",
  describe: async (DBClusterSnapshotIdentifier) => {
    const { DBClusterSnapshots } = await rdsClient().describeDBClusterSnapshots(
      { DBClusterSnapshotIdentifier },
    );
    return DBClusterSnapshots?.filter(
      (entry) =>
        entry.DBClusterSnapshotIdentifier === DBClusterSnapshotIdentifier,
    );
  },
  arnOf: (live: LiveSnapshot) => live.DBClusterSnapshotArn,
  attributes: async (DBClusterSnapshotIdentifier) =>
    (
      await rdsClient().describeDBClusterSnapshotAttributes({
        DBClusterSnapshotIdentifier,
      })
    ).DBClusterSnapshotAttributesResult.DBClusterSnapshotAttributes,
  share: (DBClusterSnapshotIdentifier, change) =>
    rdsClient().modifyDBClusterSnapshotAttribute({
      DBClusterSnapshotIdentifier,
      AttributeName: "restore",
      ...change,
    }),
  delete: (DBClusterSnapshotIdentifier) =>
    rdsClient().deleteDBClusterSnapshot({ DBClusterSnapshotIdentifier }),
};

/**
 * Untested. Replacement is disabled. A backup of an Aurora or Multi-AZ DB
 * cluster, or a copy of one. Create fails if a cluster snapshot has the name.
 * Deploy and destroy delete the snapshot only if `AllowDeletion` is `true`.
 *
 * Follows the blueprint `aws/rds/db-cluster-snapshot` at version 1.1.0.
 */
export const RDSDBClusterSnapshot = rdsdbClusterSnapshotSchema.defineOperations(
  {
    create: (params, context) => {
      const name = params.DBClusterSnapshotIdentifier;
      const Tags = tagList(params.Tags, "Key", "Value");
      const source = params.SourceDBClusterSnapshotIdentifier;
      return createSnapshot(calls, name, params, context, {
        send: () =>
          source
            ? rdsClient().copyDBClusterSnapshot({
                SourceDBClusterSnapshotIdentifier: source,
                TargetDBClusterSnapshotIdentifier: name,
                KmsKeyId: params.KmsKeyId,
                Tags,
              })
            : rdsClient().createDBClusterSnapshot({
                DBClusterSnapshotIdentifier: name,
                DBClusterIdentifier: params.DBClusterIdentifier!,
                Tags,
              }),
        busy: source ? undefined : "InvalidDBClusterState",
      });
    },

    read: async ({ DBClusterSnapshotIdentifier }, context, params) => {
      const { live, settings } = await readSnapshot<LiveSnapshot>(
        calls,
        DBClusterSnapshotIdentifier,
        context,
        params,
      );
      return {
        DBClusterSnapshotIdentifier,
        ...settings,
        DBClusterSnapshotArn: live.DBClusterSnapshotArn,
      };
    },

    update: ({ DBClusterSnapshotIdentifier }, patch, params, state) =>
      updateSnapshot(
        calls,
        DBClusterSnapshotIdentifier,
        patch,
        params,
        state.SnapshotCreateTime,
      ),

    delete: ({ DBClusterSnapshotIdentifier }, state, context) =>
      deleteSnapshot(calls, DBClusterSnapshotIdentifier, state, context),

    rejectChange: rejectSnapshotChange,

    deriveParams: ({ config }) => {
      assertSource(
        config,
        "DBClusterIdentifier",
        "SourceDBClusterSnapshotIdentifier",
        ["KmsKeyId"],
      );
      return {};
    },
  },
);

export type RDSDBClusterSnapshotInstance = InstanceType<
  typeof RDSDBClusterSnapshot
>;
