// Checking level: untested
import * as v from "valibot";
import type { DescribeLoggingConfigurationOutput } from "@notation/blueprints-aws-network-firewall";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { sortedJson } from "@notation/utils";
import { change, orMissing, readOrMissing } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { optionalPackage } from "src/resources/utils/optional-package";
import { networkFirewallClient } from "./client";
import { NetworkFirewallFirewall } from "./network-firewall-firewall";

const NAME = "NetworkFirewallLoggingConfiguration";

const values = (
  await optionalPackage(
    "network-firewall",
    () =>
      import("@notation/blueprints-aws-network-firewall/logging-configuration"),
  )
).values;

const LogType = v.picklist(values["LogDestinationConfigs[].LogType"]);
const text = v.pipe(v.string(), v.minLength(1));

const destination = v.variant("LogDestinationType", [
  v.strictObject({
    LogType,
    LogDestinationType: v.literal("S3"),
    LogDestination: v.strictObject({
      bucketName: text,
      prefix: v.optional(text),
    }),
  }),
  v.strictObject({
    LogType,
    LogDestinationType: v.literal("CloudWatchLogs"),
    /** The name of the log group. */
    LogDestination: v.strictObject({ logGroup: text }),
  }),
  v.strictObject({
    LogType,
    LogDestinationType: v.literal("KinesisDataFirehose"),
    /** The name of the Firehose stream. */
    LogDestination: v.strictObject({ deliveryStream: text }),
  }),
]);
type Destination = v.InferOutput<typeof destination>;

type Settings = {
  LogDestinationConfigs: Destination[];
  EnableMonitoringDashboard?: boolean;
};

export type NetworkFirewallLoggingConfigurationKey = { FirewallArn: string };

export type NetworkFirewallLoggingConfigurationSchema = {
  Key: NetworkFirewallLoggingConfigurationKey;
  CreateParams: NetworkFirewallLoggingConfigurationKey & Settings;
  UpdateParams: Settings;
  ReadResult: {};
};

const networkFirewallLoggingConfiguration =
  resource<NetworkFirewallLoggingConfigurationSchema>({
    type: "aws/network-firewall/NetworkFirewallLoggingConfiguration",
    provider: "@notation/aws/resources/network-firewall",
    // The logs that AWS has already delivered stay.
    deletes: false,
    untested: true,
    // The update that creates it also changes what someone else configured.
    requireCreateResult: true,
    // Logging has to be off before AWS deletes a firewall.
    blocksDeleteOf: [NetworkFirewallFirewall.type],
  });

const networkFirewallLoggingConfigurationSchema =
  networkFirewallLoggingConfiguration.defineSchema({
    FirewallArn: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.string(),
        v.maxLength(256),
        v.regex(
          /^arn:[^:]+:network-firewall:[^:]+:\d{12}:.+$/,
          "Expected the ARN of a firewall",
        ),
      ),
    },
    /** Where the logs go. This is the whole list of the firewall. */
    LogDestinationConfigs: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.array(destination),
        v.minLength(1),
        v.check(
          (entries) => new Set(entries.map(idOf)).size === entries.length,
          "Expected each destination once",
        ),
      ),
    },
    /** Whether the AWS console shows a dashboard. Without it, deploy leaves it. */
    EnableMonitoringDashboard: {
      propertyType: "param",
      presence: "optional",
      value: v.boolean(),
    },
  } as const);

/**
 * Untested. Replacement is disabled. Writes the alerts, flows and TLS events of
 * a firewall to logs. Create fails when the firewall already has a log, and
 * deploy doesn't take it over. Delete succeeds when the firewall or its logging
 * is already gone.
 *
 * Follows the blueprint `aws/network-firewall/logging-configuration` at version
 * 1.0.0.
 */
export const NetworkFirewallLoggingConfiguration =
  networkFirewallLoggingConfigurationSchema.defineOperations({
    // AWS adds one destination with each call. After the first one, a failure
    // must not make deploy forget what it added.
    create: async (params, context) => {
      const { FirewallArn } = params;
      const [first, ...rest] = params.LogDestinationConfigs;
      if (!createdKey(context)) {
        if (destinationsOf(await describe(FirewallArn)).length > 0) {
          throw new Error(
            `The firewall ${FirewallArn} already writes logs, and Notation can't confirm that this deployment set it up. If an earlier deploy was interrupted, it may have done so. Check the logging of the firewall in AWS. Turn it off and deploy again only if it is yours.`,
          );
        }
        try {
          await send(FirewallArn, { LogDestinationConfigs: [first!] });
        } catch (error) {
          throw mapToStandardCreateError(error);
        }
      }
      if (rest.length > 0 || params.EnableMonitoringDashboard !== undefined) {
        await finishCreate(NAME, FirewallArn, context, () =>
          configure(FirewallArn, params),
        );
      }
    },

    read: async ({ FirewallArn }, _context, params) => {
      checkCreated(NAME, FirewallArn);
      const live = await describe(FirewallArn);
      const destinations = destinationsOf(live);
      if (destinations.length === 0) {
        throw new ResourceNotFoundError(`${NAME} was not found`);
      }
      const wanted = params?.LogDestinationConfigs;
      return {
        FirewallArn,
        LogDestinationConfigs:
          wanted && sameEntries(wanted, destinations) ? wanted : destinations,
        ...(params?.EnableMonitoringDashboard !== undefined && {
          EnableMonitoringDashboard: live.EnableMonitoringDashboard ?? false,
        }),
      };
    },

    update: async ({ FirewallArn }, _patch, params) => {
      await change(() => configure(FirewallArn, params));
    },

    delete: async ({ FirewallArn }, state) => {
      const live = await orMissing(describe(FirewallArn));
      if (!live) return;
      let rest = destinationsOf(live);
      if (rest.length === 0) return;
      let dashboard = live.EnableMonitoringDashboard;
      // Only if deploy turned it on.
      if (state.EnableMonitoringDashboard && dashboard) {
        dashboard = false;
        await change(() =>
          send(FirewallArn, {
            LogDestinationConfigs: rest,
            EnableMonitoringDashboard: false,
          }),
        );
      }
      while (rest.length > 0) {
        rest = rest.slice(1);
        await change(() =>
          send(FirewallArn, {
            LogDestinationConfigs: rest,
            EnableMonitoringDashboard: dashboard,
          }),
        );
      }
    },

    rejectChange: (previous, desired, { replace }) =>
      !replace &&
      desired &&
      previous.EnableMonitoringDashboard === true &&
      desired.EnableMonitoringDashboard === undefined
        ? "Set EnableMonitoringDashboard to false instead of removing it, or the dashboard stays."
        : undefined,
  });

export type NetworkFirewallLoggingConfigurationInstance = InstanceType<
  typeof NetworkFirewallLoggingConfiguration
>;

/** Names a destination with all its members, in any order. */
function idOf(entry: Destination): string {
  const { LogType, LogDestinationType, LogDestination } = entry;
  return sortedJson.encode({ LogType, LogDestinationType, LogDestination });
}

const sameEntries = (a: Destination[], b: Destination[]) =>
  sortedJson.encode(a.map(idOf).sort()) ===
  sortedJson.encode(b.map(idOf).sort());

const describe = (FirewallArn: string) =>
  readOrMissing(NAME, () =>
    networkFirewallClient().describeLoggingConfiguration({ FirewallArn }),
  );

const destinationsOf = (live: DescribeLoggingConfigurationOutput) =>
  (live.LoggingConfiguration?.LogDestinationConfigs ?? []) as Destination[];

const send = (FirewallArn: string, settings: Settings) =>
  networkFirewallClient().updateLoggingConfiguration({
    FirewallArn,
    LoggingConfiguration: {
      LogDestinationConfigs: settings.LogDestinationConfigs as {
        LogType: Destination["LogType"];
        LogDestinationType: Destination["LogDestinationType"];
        LogDestination: Record<string, string>;
      }[],
    },
    EnableMonitoringDashboard: settings.EnableMonitoringDashboard,
  });

/**
 * Makes the logging of a firewall equal to `wanted`. AWS accepts a change of
 * one destination in each call. It can edit the place that a destination writes
 * to, but not its type of log or destination.
 */
async function configure(FirewallArn: string, wanted: Settings) {
  const live = await describe(FirewallArn);
  const dashboard = live.EnableMonitoringDashboard;
  let current = destinationsOf(live);
  for (;;) {
    const next = nextList(current, wanted.LogDestinationConfigs);
    if (!next) break;
    await send(FirewallArn, {
      LogDestinationConfigs: next,
      EnableMonitoringDashboard: dashboard,
    });
    current = next;
  }
  const { EnableMonitoringDashboard } = wanted;
  if (
    EnableMonitoringDashboard !== undefined &&
    EnableMonitoringDashboard !== (dashboard ?? false)
  ) {
    await send(FirewallArn, {
      LogDestinationConfigs: current,
      EnableMonitoringDashboard,
    });
  }
}

/** Returns the list after one change, or undefined if nothing is left to do. */
function nextList(
  current: Destination[],
  wanted: Destination[],
): Destination[] | undefined {
  const has = (list: Destination[], entry: Destination) =>
    list.some((other) => idOf(other) === idOf(entry));
  const added = wanted.filter((entry) => !has(current, entry));
  const removed = current.filter((entry) => !has(wanted, entry));
  for (const old of removed) {
    const edited = added.find(
      (entry) =>
        entry.LogType === old.LogType &&
        entry.LogDestinationType === old.LogDestinationType,
    );
    if (edited) return current.map((entry) => (entry === old ? edited : entry));
  }
  if (removed.length > 0) {
    return current.filter((entry) => entry !== removed[0]);
  }
  return added.length > 0 ? [...current, added[0]!] : undefined;
}
