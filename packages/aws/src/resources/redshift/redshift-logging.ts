// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { removedParam } from "src/resources/utils/calls";
import { inConfigOrder } from "src/resources/utils/config-order";
import { isSet, knownValue } from "src/resources/utils/config-params";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";
import { redshiftClient } from "./client";
import { RedshiftCluster } from "./redshift-cluster";
import { clusterError, find, isMissing, turnOn } from "./shared";

const NAME = "RedshiftLogging";

const DESTINATIONS = ["s3", "cloudwatch"] as const;
const LOGS = ["connectionlog", "useractivitylog", "userlog"] as const;

export type RedshiftLoggingKey = { ClusterIdentifier: string };

export type RedshiftLoggingUpdateParams = {
  LogDestinationType: (typeof DESTINATIONS)[number];
  BucketName?: string;
  S3KeyPrefix?: string;
  LogExports?: (typeof LOGS)[number][];
};

export type RedshiftLoggingSchema = {
  Key: RedshiftLoggingKey;
  CreateParams: RedshiftLoggingKey & RedshiftLoggingUpdateParams;
  UpdateParams: RedshiftLoggingUpdateParams;
  ReadResult: {};
};

const logging = resource<RedshiftLoggingSchema>({
  type: "aws/redshift/RedshiftLogging",
  provider: "@notation/aws/resources/redshift",
  deletes: false,
  untested: true,
  requireCreateResult: true,
  // The setting belongs to the cluster, and is lost with it.
  blocksDeleteOf: [RedshiftCluster.type],
});

/**
 * Untested. Replacement is disabled. Where Redshift writes the audit logs of a
 * cluster. Create fails if the cluster already has audit logging, and deploy
 * doesn't take it over. If someone else turns it on between the read and the
 * create, deploy overwrites it. Delete turns audit logging off, and keeps the
 * logs.
 *
 * It doesn't publish system tables to S3 Tables, and never changes that.
 *
 * Follows the blueprint `aws/redshift/logging` at version 1.0.0.
 */
export const RedshiftLogging = logging
  .defineSchema({
    ClusterIdentifier: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(v.string(), v.minLength(1)),
    },
    LogDestinationType: {
      propertyType: "param",
      presence: "required",
      value: v.picklist(DESTINATIONS),
    },
    /**
     * For `s3`, the bucket that gets the logs, in the Region of the cluster.
     * Its policy must allow Redshift to write.
     */
    BucketName: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /** For `s3`, what the key of each log object starts with. */
    S3KeyPrefix: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.string(),
        v.regex(
          /^[\p{L}\p{Z}\p{N}_.:/=+\-@]{1,256}$/u,
          "Expected 1 to 256 letters, digits, spaces and _ . : / = + - @",
        ),
      ),
    },
    /**
     * Which logs Redshift writes. `cloudwatch` needs it. `useractivitylog` also
     * needs the parameter `enable_user_activity_logging` in the parameter group
     * of the cluster.
     */
    LogExports: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.array(v.picklist(LOGS)),
        v.minLength(
          1,
          "Expected a log. Remove the resource to turn logging off",
        ),
        v.check(
          (logs) => new Set(logs).size === logs.length,
          "Expected each log once",
        ),
      ),
    },
  } as const)
  .defineOperations({
    create: async (params, context) => {
      const { ClusterIdentifier } = params;
      await turnOn({
        cluster: ClusterIdentifier,
        context,
        isOn: async () => (await readLogging(ClusterIdentifier)) !== undefined,
        taken: `The cluster ${ClusterIdentifier} already has audit logging, and Notation can't confirm that this deployment turned it on. If you changed the ID of the resource in your code, change it back. Otherwise, copy what you need into your code, turn audit logging off in Redshift and deploy again.`,
        send: () => enable(ClusterIdentifier, params),
      });
    },

    read: async ({ ClusterIdentifier }, _context, params) => {
      const live = await readLogging(ClusterIdentifier);
      if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
      const { LogDestinationType = "s3" } = live;
      return inConfigOrder(
        {
          ClusterIdentifier,
          LogDestinationType:
            LogDestinationType as RedshiftLoggingUpdateParams["LogDestinationType"],
          BucketName: live.BucketName || undefined,
          S3KeyPrefix: live.S3KeyPrefix || undefined,
          // Redshift can list the logs of S3 even if nobody chose them.
          ...(params?.LogExports && {
            LogExports:
              live.LogExports as RedshiftLoggingUpdateParams["LogExports"],
          }),
        },
        params,
        ["LogExports"],
      );
    },

    // AWS doesn't say what happens to a setting that the request leaves out.
    update: async ({ ClusterIdentifier }, patch, params) => {
      const live = await readLogging(ClusterIdentifier);
      // CloudWatch takes no prefix, and config always names its logs.
      const same =
        params.LogDestinationType === "s3" &&
        (live?.LogDestinationType ?? "s3") === "s3";
      const unset = unsetSettings(patch, params, same ? { ...live } : {}, [
        "S3KeyPrefix",
        "LogExports",
      ]);
      try {
        await enable(ClusterIdentifier, { ...params, ...unset });
      } catch (error) {
        throw explainUnsetSettings(
          clusterError(ClusterIdentifier, error),
          unset,
        );
      }
    },

    // Without a destination, DisableLogging turns only audit logging off.
    delete: async ({ ClusterIdentifier }) => {
      if (!(await readLogging(ClusterIdentifier))) return;
      try {
        await redshiftClient().disableLogging({ ClusterIdentifier });
      } catch (error) {
        if (isMissing(error)) return;
        throw clusterError(ClusterIdentifier, error);
      }
    },

    rejectChange: (previous, desired) => {
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      // Another destination doesn't use the settings of the last one.
      if (previous.LogDestinationType !== desired.LogDestinationType) {
        return undefined;
      }
      const removed = removedParam(previous, desired, [
        "S3KeyPrefix",
        "LogExports",
      ]);
      return removed
        ? `AWS doesn't say how to remove ${removed} from the audit logging of a cluster. Set the value that you want instead. Or remove the resource and deploy, then add it again without ${removed}. Redshift doesn't log in between.`
        : undefined;
    },

    deriveParams: ({ config }) => {
      const destination = knownValue(config, "LogDestinationType");
      if (destination === "s3" && !isSet(config, "BucketName")) {
        throw new Error('The LogDestinationType "s3" needs a BucketName.');
      }
      if (destination === "cloudwatch") {
        const extra = (["BucketName", "S3KeyPrefix"] as const).find((name) =>
          isSet(config, name),
        );
        if (extra) {
          throw new Error(
            `${extra} only works with the LogDestinationType "s3".`,
          );
        }
        if (!isSet(config, "LogExports")) {
          throw new Error(
            'The LogDestinationType "cloudwatch" needs LogExports, which says what to log.',
          );
        }
      }
      return {};
    },
  });

export type RedshiftLoggingInstance = InstanceType<typeof RedshiftLogging>;

/** Returns the audit logging, or undefined if it is off or has no cluster. */
async function readLogging(ClusterIdentifier: string) {
  const live = await find(() =>
    redshiftClient().describeLoggingStatus({ ClusterIdentifier }),
  );
  // Redshift publishes system tables to S3 Tables apart from the audit logs.
  return live?.LoggingEnabled && live.LogDestinationType !== "s3table"
    ? live
    : undefined;
}

const enable = (
  ClusterIdentifier: string,
  params: RedshiftLoggingUpdateParams,
) =>
  redshiftClient().enableLogging({
    ClusterIdentifier,
    LogDestinationType: params.LogDestinationType,
    BucketName: params.BucketName,
    S3KeyPrefix: params.S3KeyPrefix,
    LogExports: params.LogExports,
  });
