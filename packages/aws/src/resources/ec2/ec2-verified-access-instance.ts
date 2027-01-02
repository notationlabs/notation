// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { ec2Client } from "src/resources/ec2/client";
import {
  configureNew,
  createdId,
  createOnce,
  isFound,
  readOrMissing,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { mapToStandardError } from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { settingsOfOthers } from "src/resources/utils/live-members";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import {
  tagSpecifications,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { explainUnsetSettings } from "src/resources/utils/unset-settings";

const text = v.pipe(v.string(), v.minLength(1));
const off = v.strictObject({ Enabled: v.literal(false) });
const on = { Enabled: v.literal(true) };

const accessLogs = v.strictObject({
  S3: v.optional(
    v.variant("Enabled", [
      off,
      v.strictObject({
        ...on,
        BucketName: text,
        Prefix: v.optional(text),
        /** The ID of the account that owns the bucket. */
        BucketOwner: v.optional(text),
      }),
    ]),
  ),
  CloudWatchLogs: v.optional(
    v.variant("Enabled", [off, v.strictObject({ ...on, LogGroup: text })]),
  ),
  KinesisDataFirehose: v.optional(
    v.variant("Enabled", [
      off,
      v.strictObject({ ...on, DeliveryStream: text }),
    ]),
  ),
  LogVersion: v.optional(v.picklist(["ocsf-0.1", "ocsf-1.0.0-rc.2"])),
  /** Whether the logs have what the trust providers say about a person. */
  IncludeTrustContext: v.optional(v.boolean()),
});

type AccessLogs = v.InferOutput<typeof accessLogs>;

export type EC2VerifiedAccessInstanceUpdateParams = {
  Description?: string;
  CidrEndpointsCustomSubDomain?: string;
  AccessLogs?: AccessLogs;
  Tags?: Tags;
};

export type EC2VerifiedAccessInstanceCreateParams =
  EC2VerifiedAccessInstanceUpdateParams & { FIPSEnabled?: boolean };

export type EC2VerifiedAccessInstanceSchema = {
  Key: { VerifiedAccessInstanceId: string };
  CreateParams: EC2VerifiedAccessInstanceCreateParams;
  UpdateParams: EC2VerifiedAccessInstanceUpdateParams;
  ReadResult: { Nameservers?: string[] };
};

const ec2VerifiedAccessInstance = resource<EC2VerifiedAccessInstanceSchema>({
  type: "aws/ec2/EC2VerifiedAccessInstance",
  provider: "@notation/aws/resources/ec2",
  deletes: ({ CidrEndpointsCustomSubDomain }) =>
    CidrEndpointsCustomSubDomain
      ? "name servers of the custom subdomain"
      : false,
  readLagsCreate: true,
  untested: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;

const ec2VerifiedAccessInstanceSchema = ec2VerifiedAccessInstance.defineSchema({
  VerifiedAccessInstanceId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Description: { ...optional, value: text },
  /** Whether the instance uses cryptography that follows FIPS. */
  FIPSEnabled: { ...optional, immutable: true, value: v.boolean() },
  /** The domain for endpoints that lead to a range of addresses. */
  CidrEndpointsCustomSubDomain: { ...optional, value: text },
  /**
   * Where the logs of each access go. Deploy turns off a destination that is
   * left out. If the whole field is left out, deploy doesn't look at the logs.
   */
  AccessLogs: { ...optional, value: accessLogs },
  Tags: { ...optional, value: tagsValue, default: {} },
  /** The name servers to set for the custom subdomain at its parent domain. */
  Nameservers: {
    propertyType: "computed",
    presence: "optional",
    value: v.array(v.string()),
  },
} as const);

/**
 * An AWS Verified Access instance, which has the trust providers and the groups
 * of applications. Deploy doesn't attach trust providers.
 *
 * Follows the blueprint `aws/ec2/verified-access-instance` at version 1.1.0.
 */
export const EC2VerifiedAccessInstance =
  ec2VerifiedAccessInstanceSchema.defineOperations({
    create: async (params, context) => {
      const ec2 = ec2Client();
      const { AccessLogs, Tags, ...settings } = params;
      let id = createdId(context);
      if (!id) {
        const { VerifiedAccessInstance } = await createOnce(
          context,
          (ClientToken) =>
            ec2.createVerifiedAccessInstance({
              ...settings,
              ClientToken,
              TagSpecifications: tagSpecifications(
                Tags,
                "verified-access-instance",
              ),
            }),
        );
        id = VerifiedAccessInstance?.VerifiedAccessInstanceId;
        if (!id) {
          throw new Error(
            "EC2 returned no ID for the Verified Access instance. Check the instances in EC2 before you deploy again.",
          );
        }
      }
      const key = { VerifiedAccessInstanceId: id };
      if (AccessLogs) {
        await configureNew(id, context, {
          configure: () => setLogs(id, AccessLogs),
          delete: () => ec2.deleteVerifiedAccessInstance(key),
        });
      }
      return key;
    },

    // FIPSEnabled is left out, because EC2 can't change it.
    read: async (key, _context, params) => {
      const id = key.VerifiedAccessInstanceId;
      const instance = await describe(id);
      const live = {
        Description: instance.Description,
        CidrEndpointsCustomSubDomain:
          instance.CidrEndpointsCustomSubDomain?.SubDomain,
      };
      return {
        ...key,
        ...observedSettings<EC2VerifiedAccessInstanceUpdateParams>(
          ["Description", "CidrEndpointsCustomSubDomain"],
          live,
          params,
        ),
        ...(params?.AccessLogs && {
          AccessLogs: readLogs(await describeLogs(id), params.AccessLogs),
        }),
        Tags: tagsOfList(instance.Tags, "Key", "Value"),
        Nameservers: instance.CidrEndpointsCustomSubDomain?.Nameservers,
      };
    },

    update: async (key, patch, params) => {
      const id = key.VerifiedAccessInstanceId;
      const instance = await describe(id);
      const { AccessLogs } = params;
      const logs =
        "AccessLogs" in patch && AccessLogs
          ? withLiveSettings(await describeLogs(id), AccessLogs)
          : undefined;
      try {
        if ("Description" in patch || "CidrEndpointsCustomSubDomain" in patch) {
          // AWS doesn't say what happens to one that the request leaves out.
          await ec2Client().modifyVerifiedAccessInstance({
            ...key,
            Description: params.Description ?? instance.Description,
            CidrEndpointsCustomSubDomain:
              params.CidrEndpointsCustomSubDomain ??
              instance.CidrEndpointsCustomSubDomain?.SubDomain,
          });
        }
      } catch (error) {
        throw mapToStandardError(error);
      }
      if (logs && AccessLogs) {
        try {
          await setLogs(id, logs);
        } catch (error) {
          throw explainUnsetSettings(
            mapToStandardError(error),
            settingsOfOthers(logs, AccessLogs, "AccessLogs"),
          );
        }
      }
      if ("Tags" in patch) {
        const current = tagsOfList(instance.Tags, "Key", "Value");
        await setTags(id, current, params.Tags ?? {});
      }
    },

    delete: async (key) => {
      // The blueprint has no error for an instance that is gone.
      const exists = () =>
        isFound(() => describe(key.VerifiedAccessInstanceId));
      if (!(await exists())) return;
      try {
        await ec2Client().deleteVerifiedAccessInstance(key);
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    rejectChange: (previous, desired) => {
      if (!desired) return undefined;
      const { Description, CidrEndpointsCustomSubDomain, AccessLogs } =
        previous;
      const removed =
        removedMember(
          {
            Description,
            CidrEndpointsCustomSubDomain,
            AccessLogs: AccessLogs && { LogVersion: AccessLogs.LogVersion },
          },
          desired,
        ) ??
        // Deploy turns off a bucket that is left out, but can't change only
        // where in the bucket the logs go.
        (desired.AccessLogs?.S3?.Enabled
          ? removedMember(
              AccessLogs?.S3,
              desired.AccessLogs.S3,
              "AccessLogs.S3",
            )
          : undefined);
      if (removed === "AccessLogs") {
        return "Without AccessLogs, the instance would go on logging. Set Enabled to false for each destination to stop the logs.";
      }
      return (
        removed &&
        `AWS doesn't document how to remove ${removed} from a Verified Access instance. Set the value that you want instead.`
      );
    },
  });

export type EC2VerifiedAccessInstanceInstance = InstanceType<
  typeof EC2VerifiedAccessInstance
>;

/** Finds the instance in the list, which EC2 can give without an error. */
async function describe(id: string) {
  const instance = await readOrMissing("The Verified Access instance", () =>
    findEntry(
      async (NextToken) => {
        const page = await ec2Client().describeVerifiedAccessInstances({
          NextToken,
        });
        return { entries: page.VerifiedAccessInstances, next: page.NextToken };
      },
      (entry) => [entry.VerifiedAccessInstanceId],
      [id],
    ),
  );
  if (!instance) {
    throw new ResourceNotFoundError(
      `The Verified Access instance ${id} was not found`,
    );
  }
  return instance;
}

// The type in the blueprint has only the ID.
type Logs = {
  VerifiedAccessInstanceId: string;
  AccessLogs?: {
    S3?: {
      Enabled?: boolean;
      BucketName?: string;
      Prefix?: string;
      BucketOwner?: string;
    };
    CloudWatchLogs?: { Enabled?: boolean; LogGroup?: string };
    KinesisDataFirehose?: { Enabled?: boolean; DeliveryStream?: string };
    LogVersion?: string;
    IncludeTrustContext?: boolean;
  };
};

async function describeLogs(id: string): Promise<Logs["AccessLogs"]> {
  const logs = await readOrMissing("The Verified Access instance", () =>
    findEntry<Logs>(
      async (NextToken) => {
        const page =
          await ec2Client().describeVerifiedAccessInstanceLoggingConfigurations(
            { VerifiedAccessInstanceIds: [id], NextToken },
          );
        return { entries: page.LoggingConfigurations, next: page.NextToken };
      },
      (entry) => [entry.VerifiedAccessInstanceId],
      [id],
    ),
  );
  return logs?.AccessLogs;
}

const DESTINATIONS = ["S3", "CloudWatchLogs", "KinesisDataFirehose"] as const;

/**
 * Returns the logs in the form of config. A destination that is on, but that
 * config doesn't have, stays in, so that deploy turns it off.
 */
function readLogs(live: Logs["AccessLogs"], wanted: AccessLogs): AccessLogs {
  const logs: Record<string, unknown> = {};
  for (const name of DESTINATIONS) {
    const destination = live?.[name]?.Enabled ? live[name] : { Enabled: false };
    if (wanted[name]) {
      Object.assign(
        logs,
        observedSettings<Record<string, unknown>>(
          [name],
          { [name]: destination },
          wanted,
        ),
      );
    } else if (destination.Enabled) {
      logs[name] = destination;
    }
  }
  if (wanted.LogVersion) logs.LogVersion = live?.LogVersion;
  const trust = live?.IncludeTrustContext ?? false;
  if (wanted.IncludeTrustContext !== undefined || trust) {
    logs.IncludeTrustContext = trust;
  }
  return logs as AccessLogs;
}

/**
 * Adds the live settings that config doesn't set and that the read doesn't show:
 * the version of the logs, and where in the bucket they go. Another bucket can
 * have another owner.
 */
function withLiveSettings(live: Logs["AccessLogs"], logs: AccessLogs) {
  const { S3 } = logs;
  const bucket = live?.S3;
  return {
    ...logs,
    ...(!logs.LogVersion &&
      live?.LogVersion && {
        LogVersion: live.LogVersion as AccessLogs["LogVersion"],
      }),
    ...(S3?.Enabled &&
      bucket?.Enabled && {
        S3: {
          ...(bucket.Prefix && { Prefix: bucket.Prefix }),
          ...(bucket.BucketOwner &&
            bucket.BucketName === S3.BucketName && {
              BucketOwner: bucket.BucketOwner,
            }),
          ...S3,
        },
      }),
  } satisfies AccessLogs;
}

/**
 * Sends every setting that can be turned off, because AWS doesn't say what
 * happens to one that the request leaves out.
 */
const setLogs = (VerifiedAccessInstanceId: string, logs: AccessLogs) =>
  ec2Client().modifyVerifiedAccessInstanceLoggingConfiguration({
    VerifiedAccessInstanceId,
    AccessLogs: {
      S3: logs.S3 ?? { Enabled: false },
      CloudWatchLogs: logs.CloudWatchLogs ?? { Enabled: false },
      KinesisDataFirehose: logs.KinesisDataFirehose ?? { Enabled: false },
      LogVersion: logs.LogVersion,
      IncludeTrustContext: logs.IncludeTrustContext ?? false,
    },
  });
