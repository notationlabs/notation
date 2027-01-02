// Checking level: untested
import { resource, sameValue } from "@notation/resource";
import type {
  DescribeDBProxyTargetGroupsOutput,
  ModifyDBProxyTargetGroupInput,
} from "@notation/blueprints-aws-rds";
import * as v from "valibot";
import { mapToStandardError } from "src/resources/utils/errors";
import { rdsClient } from "./client";
import {
  allEntries,
  changeError,
  isMissing,
  notFound,
  proxyName,
  TargetGroupName,
} from "./proxy";
import { RDSDBProxy } from "./rdsdb-proxy";

export type RDSDBProxyTargetGroupKey = { DBProxyName: string };

export type RDSDBProxyTargetGroupUpdateParams = {
  MaxConnectionsPercent: number;
  MaxIdleConnectionsPercent: number;
  ConnectionBorrowTimeout?: number;
  SessionPinningFilters?: "EXCLUDE_VARIABLE_SETS"[];
};

export type RDSDBProxyTargetGroupSchema = {
  Key: RDSDBProxyTargetGroupKey;
  CreateParams: RDSDBProxyTargetGroupKey & RDSDBProxyTargetGroupUpdateParams;
  UpdateParams: RDSDBProxyTargetGroupUpdateParams;
  ReadResult: { TargetGroupArn: string };
};

const rdsdbProxyTargetGroup = resource<RDSDBProxyTargetGroupSchema>({
  type: "aws/rds/RDSDBProxyTargetGroup",
  provider: "@notation/aws/resources/rds",
  // A delete leaves the settings as they are.
  deletes: false,
  untested: true,
  // RDS makes the group with the proxy, so a new proxy has the defaults again.
  blocksDeleteOf: [RDSDBProxy.type],
});

const whole = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

const rdsdbProxyTargetGroupSchema = rdsdbProxyTargetGroup.defineSchema({
  DBProxyName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: proxyName,
    rejectReplace: () =>
      "The settings belong to one proxy. Declare another resource with its own ID for the other proxy.",
  },
  /**
   * The most connections that the proxy opens, as a percentage of the
   * `max_connections` of the database.
   */
  MaxConnectionsPercent: {
    propertyType: "param",
    presence: "required",
    value: whole(1, 100),
  },
  /** The most idle connections that the proxy keeps, as the same percentage. */
  MaxIdleConnectionsPercent: {
    propertyType: "param",
    presence: "required",
    value: whole(0, 100),
  },
  /** How many seconds a client waits for a free connection. */
  ConnectionBorrowTimeout: {
    propertyType: "param",
    presence: "optional",
    default: 120,
    value: whole(0, 300),
  },
  /** Statements that don't pin a client to a connection. Only for MySQL. */
  SessionPinningFilters: {
    propertyType: "param",
    presence: "optional",
    default: [] as "EXCLUDE_VARIABLE_SETS"[],
    value: v.pipe(
      v.array(v.picklist(["EXCLUDE_VARIABLE_SETS"])),
      v.maxLength(1),
    ),
  },
  TargetGroupArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

const KIND = "RDSDBProxyTargetGroup";

/**
 * Untested. Replacement is disabled. The connection pool settings of a proxy.
 * Every proxy has one target group, so create changes its settings, and delete
 * leaves them as they are. Create fails if someone else changed them before.
 *
 * Deploy doesn't manage the initialization query, because it can contain a
 * secret, and the state would show it. An update keeps the query.
 *
 * Follows the blueprint `aws/rds/db-proxy-target-group` at version 1.0.0.
 */
export const RDSDBProxyTargetGroup =
  rdsdbProxyTargetGroupSchema.defineOperations({
    create: async (params) => {
      const problem = invalidSettings(params);
      if (problem) throw new Error(problem);
      const live = await readGroup(params.DBProxyName);
      const current = settingsOf(live);
      const wanted = wantedSettings(params);
      if (sameValue(current, wanted)) return;
      if (!isDefault(current)) {
        throw new Error(
          `Refusing to overwrite the pool settings of the proxy ${params.DBProxyName}, because someone else set them: ${JSON.stringify(current)}. Deploy these settings first, and then change them.`,
        );
      }
      await modify(params.DBProxyName, wanted, live);
    },

    read: async ({ DBProxyName }) => {
      const live = await readGroup(DBProxyName);
      return {
        DBProxyName,
        ...settingsOf(live),
        TargetGroupArn: live.TargetGroupArn,
      } as RDSDBProxyTargetGroupKey &
        RDSDBProxyTargetGroupUpdateParams & { TargetGroupArn: string };
    },

    update: async ({ DBProxyName }, _patch, params) =>
      modify(DBProxyName, wantedSettings(params), await readGroup(DBProxyName)),

    // No call deletes a group. Its defaults could open more connections than
    // the database has left for other proxies.
    delete: async () => {},

    rejectChange: (_previous, desired) => desired && invalidSettings(desired),
  });

export type RDSDBProxyTargetGroupInstance = InstanceType<
  typeof RDSDBProxyTargetGroup
>;

type Group = DescribeDBProxyTargetGroupsOutput["TargetGroups"][number];
type Pool = NonNullable<ModifyDBProxyTargetGroupInput["ConnectionPoolConfig"]>;

/** Why the settings don't go together, as far as they are known. */
function invalidSettings({
  MaxConnectionsPercent: most,
  MaxIdleConnectionsPercent: idle,
}: RDSDBProxyTargetGroupUpdateParams): string | undefined {
  return typeof most === "number" && typeof idle === "number" && idle > most
    ? "MaxIdleConnectionsPercent can't be higher than MaxConnectionsPercent."
    : undefined;
}

const wantedSettings = (params: RDSDBProxyTargetGroupUpdateParams) => ({
  MaxConnectionsPercent: params.MaxConnectionsPercent,
  MaxIdleConnectionsPercent: params.MaxIdleConnectionsPercent,
  ConnectionBorrowTimeout: params.ConnectionBorrowTimeout ?? 120,
  SessionPinningFilters: params.SessionPinningFilters ?? [],
});

const settingsOf = ({ ConnectionPoolConfig: pool }: Group) => ({
  MaxConnectionsPercent: pool?.MaxConnectionsPercent,
  MaxIdleConnectionsPercent: pool?.MaxIdleConnectionsPercent,
  ConnectionBorrowTimeout: pool?.ConnectionBorrowTimeout,
  SessionPinningFilters: pool?.SessionPinningFilters ?? [],
});

/** Whether nobody has changed the settings. SQL Server has other defaults. */
function isDefault(pool: ReturnType<typeof settingsOf>): boolean {
  const { MaxConnectionsPercent: most, MaxIdleConnectionsPercent: idle } = pool;
  return (
    (most === 100 || most === 10) &&
    (idle === undefined || idle === most / 2) &&
    pool.ConnectionBorrowTimeout === 120 &&
    pool.SessionPinningFilters.length === 0
  );
}

async function readGroup(DBProxyName: string): Promise<Group> {
  let groups: Group[];
  try {
    groups = await allEntries(async (Marker) => {
      const page = await rdsClient().describeDBProxyTargetGroups({
        DBProxyName,
        TargetGroupName,
        Marker,
      });
      return { entries: page.TargetGroups, next: page.Marker };
    });
  } catch (error) {
    if (isMissing(error)) throw notFound(KIND, error);
    throw mapToStandardError(error);
  }
  const group = groups.find((entry) => entry.TargetGroupName === "default");
  if (!group) throw notFound(KIND);
  return group;
}

async function modify(
  DBProxyName: string,
  wanted: ReturnType<typeof wantedSettings>,
  live: Group,
): Promise<void> {
  const { SessionPinningFilters, ...settings } = wanted;
  const pool: Pool = { ...settings };
  // Only MySQL takes filters, so the request names them only if there are any.
  if (
    SessionPinningFilters.length > 0 ||
    settingsOf(live).SessionPinningFilters.length > 0
  ) {
    pool.SessionPinningFilters = SessionPinningFilters;
  }
  // AWS doesn't say whether an update without the query removes it.
  const query = live.ConnectionPoolConfig?.InitQuery;
  if (query) pool.InitQuery = query;
  try {
    await rdsClient().modifyDBProxyTargetGroup({
      DBProxyName,
      TargetGroupName,
      ConnectionPoolConfig: pool,
    });
  } catch (error) {
    throw changeError(DBProxyName, error);
  }
}
