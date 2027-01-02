// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { redshiftClient } from "./client";
import { RedshiftCluster } from "./redshift-cluster";
import { clusterError, isMissing, readCluster, turnOn } from "./shared";

const NAME = "RedshiftSnapshotCopyConfiguration";

export type RedshiftSnapshotCopyConfigurationKey = {
  ClusterIdentifier: string;
};

export type RedshiftSnapshotCopyConfigurationUpdateParams = {
  RetentionPeriod: number;
  ManualSnapshotRetentionPeriod?: number;
  DeleteOlderCopies?: boolean;
};

export type RedshiftSnapshotCopyConfigurationCreateParams =
  RedshiftSnapshotCopyConfigurationKey &
    RedshiftSnapshotCopyConfigurationUpdateParams & {
      DestinationRegion: string;
      SnapshotCopyGrantName?: string;
    };

export type RedshiftSnapshotCopyConfigurationSchema = {
  Key: RedshiftSnapshotCopyConfigurationKey;
  CreateParams: RedshiftSnapshotCopyConfigurationCreateParams;
  UpdateParams: RedshiftSnapshotCopyConfigurationUpdateParams;
  ReadResult: {};
};

const fixed = (name: string) => () =>
  `Redshift can't change ${name} while it copies the snapshots of a cluster, and Notation doesn't know what happens to the copies when the copying ends. Set it back. To change it, remove the resource and deploy, then add it again with the new value.`;

const copyConfiguration = resource<RedshiftSnapshotCopyConfigurationSchema>({
  type: "aws/redshift/RedshiftSnapshotCopyConfiguration",
  provider: "@notation/aws/resources/redshift",
  // AWS doesn't say whether the automated copies stay after the copying ends.
  deletes: "automated snapshot copies in the other Region, if AWS removes them",
  untested: true,
  requireCreateResult: true,
  // The setting belongs to the cluster, and is lost with it.
  blocksDeleteOf: [RedshiftCluster.type],
});

/**
 * Untested. Replacement is disabled. Makes Redshift copy each snapshot of a
 * cluster to another Region. Create fails if the cluster already has such a
 * copy, and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/redshift/snapshot-copy-configuration` at version
 * 1.0.0.
 */
export const RedshiftSnapshotCopyConfiguration = copyConfiguration
  .defineSchema({
    ClusterIdentifier: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(v.string(), v.minLength(1)),
      rejectReplace: fixed("ClusterIdentifier"),
    },
    /** The Region that gets the copies, such as `eu-central-1`. */
    DestinationRegion: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
      rejectReplace: fixed("DestinationRegion"),
    },
    /**
     * The snapshot copy grant in the other Region. A cluster that is encrypted
     * with a KMS key needs it.
     */
    SnapshotCopyGrantName: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
      rejectReplace: fixed("SnapshotCopyGrantName"),
    },
    /** How many days Redshift keeps the copy of an automated snapshot. */
    RetentionPeriod: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(35)),
    },
    /**
     * How many days Redshift keeps the copy of a manual snapshot, from 1 to
     * 3653, or -1 to keep it. A change applies only to new copies.
     */
    ManualSnapshotRetentionPeriod: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.number(),
        v.integer(),
        v.check(
          (days) => days === -1 || (days >= 1 && days <= 3653),
          "Expected a number of days from 1 to 3653, or -1 to keep the copies",
        ),
      ),
    },
    /** Lets deploy lower `RetentionPeriod`, which deletes the copies that are older. */
    DeleteOlderCopies: {
      propertyType: "param",
      presence: "optional",
      default: false,
      value: v.boolean(),
    },
  } as const)
  .defineOperations({
    create: async (params, context) => {
      const { ClusterIdentifier } = params;
      await turnOn({
        cluster: ClusterIdentifier,
        context,
        isOn: async () => Boolean(await findCopy(ClusterIdentifier)),
        taken: `Redshift already copies the snapshots of the cluster ${ClusterIdentifier} to another Region, and Notation can't confirm that this deployment set that up. If you changed the ID of the resource in your code, change it back. Otherwise, check in Redshift who uses the copies. Turn the copying off there and deploy again only if nobody does.`,
        send: () =>
          redshiftClient().enableSnapshotCopy({
            ClusterIdentifier,
            DestinationRegion: params.DestinationRegion,
            RetentionPeriod: params.RetentionPeriod,
            SnapshotCopyGrantName: params.SnapshotCopyGrantName,
            ManualSnapshotRetentionPeriod: params.ManualSnapshotRetentionPeriod,
          }),
      });
    },

    // The Region and the grant are left out, because a difference in them would
    // ask for a replacement. Update and delete check the Region.
    read: async ({ ClusterIdentifier }, _context, params) => {
      const live = await findCopy(ClusterIdentifier);
      if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
      return {
        ClusterIdentifier,
        RetentionPeriod: live.RetentionPeriod,
        ...(params?.ManualSnapshotRetentionPeriod !== undefined && {
          ManualSnapshotRetentionPeriod: live.ManualSnapshotRetentionPeriod,
        }),
      };
    },

    update: async ({ ClusterIdentifier }, patch, params) => {
      const live = await findCopy(ClusterIdentifier);
      if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
      const other = otherRegion(
        ClusterIdentifier,
        live.DestinationRegion,
        params.DestinationRegion,
      );
      if (other) throw new Error(`${other} Deploy changed nothing.`);
      const { RetentionPeriod, ManualSnapshotRetentionPeriod } = params;
      if ("RetentionPeriod" in patch) {
        // Someone can have made the live period longer since the plan.
        const reason = lowers(live.RetentionPeriod, params);
        if (reason) throw new Error(reason);
        await modify({ ClusterIdentifier, RetentionPeriod });
      }
      if (
        "ManualSnapshotRetentionPeriod" in patch &&
        ManualSnapshotRetentionPeriod !== undefined
      ) {
        await modify({
          ClusterIdentifier,
          RetentionPeriod: ManualSnapshotRetentionPeriod,
          Manual: true,
        });
      }
    },

    delete: async ({ ClusterIdentifier }, state) => {
      const live = await findCopy(ClusterIdentifier);
      if (!live) return;
      const other = otherRegion(
        ClusterIdentifier,
        live.DestinationRegion,
        state?.DestinationRegion,
      );
      if (other) {
        throw new Error(
          `${other} Turn the copying off in Redshift if nobody needs it.`,
        );
      }
      try {
        await redshiftClient().disableSnapshotCopy({ ClusterIdentifier });
      } catch (error) {
        if (isMissing(error)) return;
        throw clusterError(ClusterIdentifier, error);
      }
    },

    rejectChange: (previous, desired) => {
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      return (
        lowers(previous.RetentionPeriod, desired) ??
        (previous.ManualSnapshotRetentionPeriod !== undefined &&
        desired.ManualSnapshotRetentionPeriod === undefined
          ? "AWS doesn't say how to remove ManualSnapshotRetentionPeriod. Set the value that you want instead."
          : undefined)
      );
    },
  });

export type RedshiftSnapshotCopyConfigurationInstance = InstanceType<
  typeof RedshiftSnapshotCopyConfiguration
>;

/** Why deploy doesn't lower the period, which would delete copies. */
function lowers(
  before: unknown,
  {
    RetentionPeriod,
    DeleteOlderCopies,
  }: RedshiftSnapshotCopyConfigurationUpdateParams,
): string | undefined {
  return typeof before === "number" &&
    typeof RetentionPeriod === "number" &&
    RetentionPeriod < before &&
    DeleteOlderCopies !== true
    ? `Lowering RetentionPeriod from ${before} to ${RetentionPeriod} days deletes every automated copy that is older. Set DeleteOlderCopies to true as well if you want that.`
    : undefined;
}

/** What is wrong if the copies go to another Region than deploy set. */
const otherRegion = (
  cluster: string,
  live: string | undefined,
  recorded: string | undefined,
) =>
  live === undefined || recorded === undefined || live === recorded
    ? undefined
    : `Redshift copies the snapshots of the cluster ${cluster} to ${live}, but this deployment set ${recorded}. Someone changed that outside Notation.`;

/** Returns undefined if the cluster is gone, or doesn't copy its snapshots. */
async function findCopy(ClusterIdentifier: string) {
  let cluster;
  try {
    cluster = await readCluster(NAME, ClusterIdentifier);
  } catch (error) {
    if (ResourceNotFoundError.is(error)) return undefined;
    throw error;
  }
  const status = cluster.ClusterSnapshotCopyStatus;
  return status?.DestinationRegion ? status : undefined;
}

async function modify(input: {
  ClusterIdentifier: string;
  RetentionPeriod: number;
  Manual?: boolean;
}): Promise<void> {
  try {
    await redshiftClient().modifySnapshotCopyRetentionPeriod(input);
  } catch (error) {
    throw clusterError(input.ClusterIdentifier, error);
  }
}
