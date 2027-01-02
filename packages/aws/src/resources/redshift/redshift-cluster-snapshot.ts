// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import type { DescribeClusterSnapshotsOutput } from "@notation/blueprints-aws-redshift";
import { tagsValue } from "src/resources/tags";
import { databaseName } from "src/resources/utils/database/names";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { checkCreated, createdKey } from "src/resources/utils/finish-create";
import { finishLongCreate } from "src/resources/utils/finish-long-create";
import { isSet } from "src/resources/utils/is-set";
import {
  tagList,
  tagsOfList,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { redshiftClient } from "./client";
import {
  clusterError,
  find,
  knownError,
  messageOf,
  standard,
  writeTags,
} from "./shared";

const NAME = "RedshiftClusterSnapshot";

/** Keeps a snapshot until someone deletes it. */
const FOREVER = -1;

export type RedshiftClusterSnapshotKey = { SnapshotIdentifier: string };

export type RedshiftClusterSnapshotUpdateParams = {
  ManualSnapshotRetentionPeriod?: number;
  AllowDeletion?: boolean;
  Tags?: Tags;
};

export type RedshiftClusterSnapshotCreateParams = RedshiftClusterSnapshotKey &
  RedshiftClusterSnapshotUpdateParams & {
    ClusterIdentifier?: string;
    SourceSnapshotIdentifier?: string;
    SourceSnapshotClusterIdentifier?: string;
  };

export type RedshiftClusterSnapshotSchema = {
  Key: RedshiftClusterSnapshotKey;
  CreateParams: RedshiftClusterSnapshotCreateParams;
  UpdateParams: RedshiftClusterSnapshotUpdateParams;
  ReadResult: { SnapshotArn?: string; SnapshotCreateTime: string };
};

const text = v.pipe(v.string(), v.minLength(1));

const fixed = (name: string) => () =>
  `A snapshot has the data of one moment, so ${name} can't change. Set it back, or declare another snapshot with its own ID and name.`;

const fixedParam = (name: string) =>
  ({
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: text,
    rejectReplace: fixed(name),
  }) as const;

const clusterSnapshot = resource<RedshiftClusterSnapshotSchema>({
  type: "aws/redshift/RedshiftClusterSnapshot",
  provider: "@notation/aws/resources/redshift",
  deletes: "the backup in the snapshot",
  untested: true,
  requireCreateResult: true,
});

/**
 * Untested. Replacement is disabled. A manual backup of a cluster, or a manual
 * copy of an automated snapshot. Create fails if a snapshot has the name.
 * Deploy and destroy delete the snapshot only if `AllowDeletion` is `true`.
 *
 * Follows the blueprint `aws/redshift/cluster-snapshot` at version 1.0.0.
 */
export const RedshiftClusterSnapshot = clusterSnapshot
  .defineSchema({
    /** The name, in lowercase. */
    SnapshotIdentifier: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: databaseName(255),
      rejectReplace: fixed("SnapshotIdentifier"),
    },
    /** The cluster to back up. Set this or `SourceSnapshotIdentifier`. */
    ClusterIdentifier: fixedParam("ClusterIdentifier"),
    /** The automated snapshot to copy, such as `rs:shop-2027-01-01-03-00-00`. */
    SourceSnapshotIdentifier: fixedParam("SourceSnapshotIdentifier"),
    /**
     * The cluster of the snapshot to copy. Redshift needs it if an IAM policy
     * names the cluster.
     */
    SourceSnapshotClusterIdentifier: fixedParam(
      "SourceSnapshotClusterIdentifier",
    ),
    /**
     * The days after which Redshift deletes the snapshot, from 1 to 3653, or -1
     * to keep it.
     */
    ManualSnapshotRetentionPeriod: {
      propertyType: "param",
      presence: "optional",
      default: FOREVER,
      value: v.pipe(
        v.number(),
        v.integer(),
        v.check(
          (days) => days === FOREVER || (days >= 1 && days <= 3653),
          "Expected a number of days from 1 to 3653, or -1 to keep the snapshot",
        ),
      ),
    },
    /**
     * Whether deploy and destroy may delete the snapshot, or make Redshift
     * delete it sooner. Without it, they refuse, because it is a backup.
     */
    AllowDeletion: {
      propertyType: "param",
      presence: "optional",
      default: false,
      value: v.boolean(),
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      default: {},
      value: tagsValue,
    },
    SnapshotArn: {
      propertyType: "computed",
      presence: "optional",
      immutable: true,
      value: v.string(),
    },
    /** The moment whose data the snapshot has, as an ISO 8601 time. */
    SnapshotCreateTime: {
      propertyType: "computed",
      presence: "required",
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async (params, context) => {
      const { SnapshotIdentifier: name, Tags } = params;
      if (createdKey(context) === undefined) await createSnapshot(params);
      // CreateClusterSnapshot takes the tags, but CopyClusterSnapshot doesn't.
      if (params.ClusterIdentifier || Object.keys(Tags ?? {}).length === 0) {
        return;
      }
      await finishLongCreate(NAME, name, context, async (current) => {
        const live = await requireSnapshot(name);
        if (CHANGING.includes(live.Status ?? "")) {
          throw waiting(`Redshift to copy the snapshot ${name}`, current);
        }
        await setTags(live, Tags);
      });
    },

    // What only the create takes is left out, because a difference in it would
    // ask for another snapshot.
    read: async ({ SnapshotIdentifier }, context) => {
      const live = await requireSnapshot(SnapshotIdentifier);
      checkState(
        `the snapshot ${SnapshotIdentifier}`,
        live.Status,
        {
          changing: [...CHANGING, "deleting"],
          failed: ["failed", "cancelled"],
        },
        context,
      );
      checkCreated(NAME, SnapshotIdentifier);
      return {
        SnapshotIdentifier,
        ManualSnapshotRetentionPeriod: live.ManualSnapshotRetentionPeriod,
        Tags: tagsOfList(live.Tags, "Key", "Value"),
        SnapshotArn: live.SnapshotArn,
        SnapshotCreateTime: createTime(live)!,
      };
    },

    update: async ({ SnapshotIdentifier }, patch, params, state) => {
      const live = await requireSnapshot(SnapshotIdentifier);
      // Also when only AllowDeletion changes. The read after this update
      // records the creation time, so a delete would then take the other
      // snapshot for ours.
      const other = otherSnapshot(live, state?.SnapshotCreateTime);
      if (other) {
        throw new Error(
          `${other} Deploy changed nothing. Delete it in Redshift if nobody needs it.`,
        );
      }
      if ("ManualSnapshotRetentionPeriod" in patch) {
        // Someone can have made the live period longer, to keep the backup.
        const reason = shortens(live.ManualSnapshotRetentionPeriod, params);
        if (reason) throw new Error(`${reason} Deploy changed nothing.`);
        // Without Force, Redshift refuses a period that has already passed.
        // With it, Redshift would delete the snapshot at once.
        try {
          await redshiftClient().modifyClusterSnapshot({
            SnapshotIdentifier,
            ManualSnapshotRetentionPeriod:
              params.ManualSnapshotRetentionPeriod ?? FOREVER,
          });
        } catch (error) {
          throw standard(error);
        }
      }
      if ("Tags" in patch) await setTags(live, params.Tags);
    },

    delete: ({ SnapshotIdentifier: name }, state, context) =>
      keepContext(context, async () => {
        const live = await findSnapshot(name);
        if (!live) return;
        if (context?.deleting || live.Status === "deleting") {
          throw waiting(`Redshift to delete the snapshot ${name}`, context, {
            deleting: true,
          });
        }
        if (state?.AllowDeletion !== true) {
          throw new ResourceDeletionRefusedError(
            `Refusing to delete the snapshot ${name}. ${KEEPS}`,
          );
        }
        const other = otherSnapshot(live, state.SnapshotCreateTime);
        if (other) {
          throw new ResourceDeletionRefusedError(
            `${other} Delete it in Redshift if nobody needs it.`,
          );
        }
        if (CHANGING.includes(live.Status ?? "")) {
          throw waiting(
            `the snapshot ${name}, which is ${live.Status}`,
            context,
          );
        }
        try {
          await redshiftClient().deleteClusterSnapshot({
            SnapshotIdentifier: name,
          });
        } catch (error) {
          const known = knownError(error);
          if (known?.kind === "not found") return;
          if (known?.kind === "refused") {
            throw new ResourceDeletionRefusedError(
              `Redshift refused to delete the snapshot ${name}: ${messageOf(error)} If other accounts can restore it, remove their access first.`,
              { cause: error },
            );
          }
          throw standard(error);
        }
        throw waiting(`Redshift to delete the snapshot ${name}`, context, {
          deleting: true,
        });
      }),

    rejectChange: (previous, desired) => {
      if (!desired) {
        return previous.AllowDeletion === true
          ? undefined
          : `This snapshot is no longer in your code. ${KEEPS}`;
      }
      if (isUnknownAfterApply(desired)) return undefined;
      return shortens(previous.ManualSnapshotRetentionPeriod, desired);
    },

    deriveParams: ({ config }) => {
      const copies = isSet(config, "SourceSnapshotIdentifier");
      if (copies === isSet(config, "ClusterIdentifier")) {
        throw new Error(
          "Set either ClusterIdentifier to take a snapshot, or SourceSnapshotIdentifier to copy an automated one.",
        );
      }
      if (!copies && isSet(config, "SourceSnapshotClusterIdentifier")) {
        throw new Error(
          "SourceSnapshotClusterIdentifier only works with SourceSnapshotIdentifier.",
        );
      }
      return {};
    },
  });

export type RedshiftClusterSnapshotInstance = InstanceType<
  typeof RedshiftClusterSnapshot
>;

const KEEPS =
  "It is a backup, so deploy deletes it only if you allow that. Set AllowDeletion to true and deploy, then remove it.";

const CHANGING = ["creating"];

/** The days of a retention period, to compare two of them. */
const lasts = (days: unknown) =>
  typeof days !== "number" ? NaN : days === FOREVER ? Infinity : days;

/** Why a change from the period `before` is refused, if it is. */
function shortens(
  before: number = FOREVER,
  wanted: RedshiftClusterSnapshotUpdateParams,
): string | undefined {
  const after = wanted.ManualSnapshotRetentionPeriod ?? FOREVER;
  return lasts(after) < lasts(before) && wanted.AllowDeletion !== true
    ? `With a ManualSnapshotRetentionPeriod of ${after} instead of ${before}, Redshift would delete this backup sooner. Set AllowDeletion to true as well if you want that.`
    : undefined;
}

type LiveSnapshot = NonNullable<
  DescribeClusterSnapshotsOutput["Snapshots"]
>[number];

async function findSnapshot(
  SnapshotIdentifier: string,
): Promise<LiveSnapshot | undefined> {
  const output = await find(() =>
    redshiftClient().describeClusterSnapshots({ SnapshotIdentifier }),
  );
  const [live, ...others] = (output?.Snapshots ?? []).filter(
    (entry) =>
      entry.SnapshotIdentifier === SnapshotIdentifier &&
      entry.Status !== "deleted",
  );
  if (others.length > 0) {
    throw new Error(
      `Redshift returned several snapshots named ${SnapshotIdentifier}.`,
    );
  }
  return live;
}

async function requireSnapshot(name: string): Promise<LiveSnapshot> {
  const live = await findSnapshot(name);
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}

async function createSnapshot(
  params: RedshiftClusterSnapshotCreateParams,
): Promise<void> {
  const { SnapshotIdentifier, ClusterIdentifier, SourceSnapshotIdentifier } =
    params;
  if (await findSnapshot(SnapshotIdentifier)) {
    throw new Error(
      `Refusing to take over an existing snapshot named ${SnapshotIdentifier}. Choose another name. If a deploy that was interrupted made it, you can also delete it in Redshift.`,
    );
  }
  const ManualSnapshotRetentionPeriod =
    params.ManualSnapshotRetentionPeriod ?? FOREVER;
  try {
    await (SourceSnapshotIdentifier
      ? redshiftClient().copyClusterSnapshot({
          SourceSnapshotIdentifier,
          SourceSnapshotClusterIdentifier:
            params.SourceSnapshotClusterIdentifier,
          TargetSnapshotIdentifier: SnapshotIdentifier,
          ManualSnapshotRetentionPeriod,
        })
      : redshiftClient().createClusterSnapshot({
          SnapshotIdentifier,
          ClusterIdentifier: ClusterIdentifier!,
          ManualSnapshotRetentionPeriod,
          Tags: tagList(params.Tags, "Key", "Value"),
        }));
  } catch (error) {
    const known = knownError(error);
    // Someone else made it since the check, so deploy must not take it over.
    if (known?.kind === "already exists") throw error;
    throw clusterError(ClusterIdentifier ?? "of the snapshot", error, () =>
      mapToStandardCreateError(error, { known }),
    );
  }
}

const createTime = (live: LiveSnapshot) =>
  live.SnapshotCreateTime && new Date(live.SnapshotCreateTime).toISOString();

/** What is wrong if another snapshot has the name now. */
function otherSnapshot(
  live: LiveSnapshot,
  recorded: string | undefined,
): string | undefined {
  const time = createTime(live);
  return recorded === undefined || time === undefined || recorded === time
    ? undefined
    : `The snapshot ${live.SnapshotIdentifier} is from ${time}, but this deployment made one from ${recorded}. Someone deleted that one, and made another with its name.`;
}

const setTags = (live: LiveSnapshot, wanted: Tags | undefined) =>
  writeTags(
    tagTarget(live.SnapshotArn, "ARN"),
    tagsOfList(live.Tags, "Key", "Value"),
    wanted,
  );
