// Checking level: untested
import { resource, ResourceOperationPendingError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeDBProxyTargetsOutput } from "@notation/blueprints-aws-rds";
import * as v from "valibot";
import { databaseName } from "src/resources/utils/database/names";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { checkCreated, createdKey } from "src/resources/utils/finish-create";
import { finishLongCreate } from "src/resources/utils/finish-long-create";
import { isSet } from "src/resources/utils/is-set";
import { keepContext } from "src/resources/utils/wait";
import { rdsClient } from "./client";
import {
  allEntries,
  changeError,
  isMissing,
  notFound,
  proxyName,
  TargetGroupName,
} from "./proxy";
import { RDSDBCluster } from "./rdsdb-cluster";
import { RDSDBInstance } from "./rdsdb-instance";
import { RDSDBProxy } from "./rdsdb-proxy";

export type RDSDBProxyTargetKey = {
  DBProxyName: string;
  DBInstanceIdentifier?: string;
  DBClusterIdentifier?: string;
};

export type RDSDBProxyTargetSchema = {
  Key: RDSDBProxyTargetKey;
  CreateParams: RDSDBProxyTargetKey;
  UpdateParams: {};
  ReadResult: {};
};

const rdsdbProxyTarget = resource<RDSDBProxyTargetSchema>({
  type: "aws/rds/RDSDBProxyTarget",
  provider: "@notation/aws/resources/rds",
  deletes: "the connection between the proxy and its database",
  requireCreateResult: true,
  untested: true,
  // RDS removes the target when its database is deleted, and the target group
  // belongs to the proxy.
  blocksDeleteOf: [RDSDBInstance.type, RDSDBCluster.type, RDSDBProxy.type],
});

const fixed = () =>
  "A proxy connects to one database, so a change would cut off its clients. Set the value back. To move the proxy to another database, remove this target and deploy, and then add the new one. The proxy has no database in between.";

/** An empty name means that the target is of the other kind. */
const database = v.union([v.literal(""), databaseName(63)]);

const rdsdbProxyTargetSchema = rdsdbProxyTarget.defineSchema({
  DBProxyName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: proxyName,
    rejectReplace: fixed,
  },
  /** The DB instance to register. Set this or `DBClusterIdentifier`. */
  DBInstanceIdentifier: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    secondaryKey: true,
    default: "",
    value: database,
    rejectReplace: fixed,
  },
  /** The DB cluster to register. Set this or `DBInstanceIdentifier`. */
  DBClusterIdentifier: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    secondaryKey: true,
    default: "",
    value: database,
    rejectReplace: fixed,
  },
} as const);

const KIND = "RDSDBProxyTarget";

/**
 * Untested. Replacement is disabled. Connects a proxy to its database, which is
 * a DB instance or a DB cluster. Create fails if the proxy already has a
 * database, and waits until the proxy can connect to the new one.
 *
 * Follows the blueprint `aws/rds/db-proxy-target` at version 1.0.0.
 */
export const RDSDBProxyTarget = rdsdbProxyTargetSchema.defineOperations({
  create: async (key, context) => {
    if (createdKey(context) === undefined) await register(key);
    await finishLongCreate(KIND, nameOf(key), context, () => checkHealth(key));
  },

  read: async (key) => {
    checkCreated(KIND, nameOf(key));
    const targets = (await readTargets(key.DBProxyName)) ?? [];
    if (!targets.some((target) => belongsTo(target, key))) throw notFound(KIND);
    return { ...key };
  },

  delete: async (key, _state, context) =>
    keepContext(context, async () => {
      try {
        await rdsClient().deregisterDBProxyTargets({
          DBProxyName: key.DBProxyName,
          TargetGroupName,
          ...identifiers(key),
        });
      } catch (error) {
        if (isMissing(error)) return;
        throw changeError(key.DBProxyName, error);
      }
    }),

  deriveParams: ({ config }) => {
    const [instance, cluster] = [
      "DBInstanceIdentifier",
      "DBClusterIdentifier",
    ].map((name) => isSet(config, name));
    if (instance === cluster) {
      throw new Error(
        "Set either DBInstanceIdentifier or DBClusterIdentifier, because a proxy connects to one database.",
      );
    }
    return {};
  },
});

export type RDSDBProxyTargetInstance = InstanceType<typeof RDSDBProxyTarget>;

type Target = DescribeDBProxyTargetsOutput["Targets"][number];

const databaseOf = (key: RDSDBProxyTargetKey) =>
  key.DBClusterIdentifier || key.DBInstanceIdentifier;

const nameOf = (key: RDSDBProxyTargetKey) =>
  `${databaseOf(key)} of the proxy ${key.DBProxyName}`;

const identifiers = (key: RDSDBProxyTargetKey) =>
  key.DBClusterIdentifier
    ? { DBClusterIdentifiers: [key.DBClusterIdentifier] }
    : { DBInstanceIdentifiers: [key.DBInstanceIdentifier!] };

/** Whether an entry is the database, or an instance of the cluster. */
const belongsTo = (target: Target, key: RDSDBProxyTargetKey) =>
  key.DBClusterIdentifier
    ? target.TrackedClusterId === key.DBClusterIdentifier ||
      (target.Type === "TRACKED_CLUSTER" &&
        target.RdsResourceId === key.DBClusterIdentifier)
    : target.Type !== "TRACKED_CLUSTER" &&
      !target.TrackedClusterId &&
      target.RdsResourceId === key.DBInstanceIdentifier;

/** Returns undefined when the proxy doesn't exist. */
async function readTargets(DBProxyName: string): Promise<Target[] | undefined> {
  try {
    return await allEntries(async (Marker) => {
      const page = await rdsClient().describeDBProxyTargets({
        DBProxyName,
        TargetGroupName,
        Marker,
      });
      return { entries: page.Targets, next: page.Marker };
    });
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw mapToStandardError(error);
  }
}

async function register(key: RDSDBProxyTargetKey): Promise<void> {
  const proxy = key.DBProxyName;
  const [live] = (await readTargets(proxy)) ?? [];
  if (live) {
    throw new Error(
      `Refusing to take over the proxy ${proxy}, because it already connects to ${live.TrackedClusterId || live.RdsResourceId}. A proxy has one database. Deregister that target first if nobody needs it.`,
    );
  }
  try {
    await rdsClient().registerDBProxyTargets({
      DBProxyName: proxy,
      TargetGroupName,
      ...identifiers(key),
    });
  } catch (error) {
    const known = matchError(error);
    // Someone else registered it since the check.
    if (known?.kind === "already exists") throw error;
    const change = changeError(proxy, error);
    throw change === error ? mapToStandardCreateError(error) : change;
  }
}

/** Throws until the proxy can connect to the database. */
async function checkHealth(key: RDSDBProxyTargetKey): Promise<void> {
  const targets = ((await readTargets(key.DBProxyName)) ?? []).filter(
    (target) => belongsTo(target, key) && target.Type !== "TRACKED_CLUSTER",
  );
  const healthy = targets.some(
    ({ TargetHealth }) => TargetHealth?.State === "AVAILABLE",
  );
  // A cluster without instances has nothing to connect to yet.
  if (healthy || (key.DBClusterIdentifier && targets.length === 0)) return;
  const reasons = targets.map(({ RdsResourceId, TargetHealth }) =>
    [
      `${RdsResourceId} is ${TargetHealth?.State ?? "unknown"}`,
      TargetHealth?.Reason,
      TargetHealth?.Description,
    ]
      .filter(Boolean)
      .join(": "),
  );
  throw new ResourceOperationPendingError(
    `The proxy can't connect to its database yet. ${reasons.join(". ")}.`,
    { retryAfterMs: 10_000 },
  );
}
