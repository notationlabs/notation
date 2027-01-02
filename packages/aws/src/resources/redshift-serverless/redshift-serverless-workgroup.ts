// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  GetWorkgroupOutput,
  UpdateWorkgroupInput,
} from "@notation/blueprints-aws-redshift-serverless";
import type { WorkgroupPricePerformanceTargetStatus } from "@notation/blueprints-aws-redshift-serverless/workgroup";
import {
  assertApplied,
  withoutUndefined,
} from "src/resources/utils/database/database";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { redshiftServerlessClient } from "./client";
import {
  assertOurs,
  nameTaken,
  readTags,
  rejectRemoval,
  sendDelete,
  sendInTurn,
  serverlessName,
  settled,
  writeTags,
  type Change,
} from "./shared";

const values = (
  await optionalPackage(
    "redshift-serverless",
    () => import("@notation/blueprints-aws-redshift-serverless/workgroup"),
  )
).values;

export type RedshiftServerlessWorkgroupKey = { WorkgroupName: string };

export type RedshiftServerlessWorkgroupUpdateParams = {
  BaseCapacity?: number;
  MaxCapacity?: number;
  PricePerformanceTarget?: {
    status: WorkgroupPricePerformanceTargetStatus;
    level?: number;
  };
  EnhancedVpcRouting?: boolean;
  ConfigParameters?: Record<string, string>;
  SecurityGroupIds?: string[];
  SubnetIds?: string[];
  PubliclyAccessible?: boolean;
  Port?: number;
  IpAddressType?: "ipv4" | "dualstack";
  TrackName?: string;
  ExtraComputeForAutomaticOptimization?: boolean;
  Tags?: Tags;
};

export type RedshiftServerlessWorkgroupCreateParams =
  RedshiftServerlessWorkgroupKey &
    RedshiftServerlessWorkgroupUpdateParams & { NamespaceName: string };

export type RedshiftServerlessWorkgroupReadResult = {
  WorkgroupArn: string;
  WorkgroupId: string;
  Endpoint: { address: string; port: number };
};

export type RedshiftServerlessWorkgroupSchema = {
  Key: RedshiftServerlessWorkgroupKey;
  CreateParams: RedshiftServerlessWorkgroupCreateParams;
  UpdateParams: RedshiftServerlessWorkgroupUpdateParams;
  ReadResult: RedshiftServerlessWorkgroupReadResult;
};

type LiveWorkgroup = GetWorkgroupOutput["workgroup"];
type Setting = Exclude<keyof RedshiftServerlessWorkgroupUpdateParams, "Tags">;

const SETTINGS: Setting[] = [
  "BaseCapacity",
  "MaxCapacity",
  "PricePerformanceTarget",
  "EnhancedVpcRouting",
  "ConfigParameters",
  "SecurityGroupIds",
  "SubnetIds",
  "PubliclyAccessible",
  "Port",
  "IpAddressType",
  "TrackName",
  "ExtraComputeForAutomaticOptimization",
];

/** What a workgroup has for a param that config leaves out. */
const DEFAULTS = {
  PubliclyAccessible: false,
  Port: 5439,
  ExtraComputeForAutomaticOptimization: false,
};

/** The params that config can stop setting. */
const RESETS = [...Object.keys(DEFAULTS), "Tags"];

const WLM = "wlm_json_configuration";

const isBaseCapacity = (capacity: number) =>
  capacity === 4 ||
  (capacity >= 8 && capacity <= 512 && capacity % 8 === 0) ||
  (capacity > 512 && capacity <= 1024 && capacity % 32 === 0);

const isPort = (port: number) =>
  (port >= 5431 && port <= 5455) || (port >= 8191 && port <= 8215);

const redshiftServerlessWorkgroup = resource<RedshiftServerlessWorkgroupSchema>(
  {
    type: "aws/redshift-serverless/RedshiftServerlessWorkgroup",
    provider: "@notation/aws/resources/redshift-serverless",
    deletes: "address, usage limits and VPC endpoints",
    requireCreateResult: true,
    untested: true,
  },
);

const redshiftServerlessWorkgroupSchema =
  redshiftServerlessWorkgroup.defineSchema({
    WorkgroupName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: serverlessName,
    },
    /** The namespace with the data. It can have one workgroup. */
    NamespaceName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: serverlessName,
    },
    /**
     * The compute in Redshift Processing Units. Without it, AWS uses 128. A
     * change can cancel queries.
     */
    BaseCapacity: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.number(),
        v.check(
          isBaseCapacity,
          "Expected 4, a multiple of 8 up to 512, or a multiple of 32 up to 1024",
        ),
      ),
    },
    /** The most compute that AWS scales to, which limits the cost. */
    MaxCapacity: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.number(), v.integer(), v.minValue(4)),
    },
    /** From 1 for the lowest cost to 100 for the most speed. */
    PricePerformanceTarget: {
      propertyType: "param",
      presence: "optional",
      value: v.strictObject({
        status: v.picklist(values["pricePerformanceTarget.status"]),
        level: v.optional(
          v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)),
        ),
      }),
    },
    /** Whether traffic to other services goes through the VPC. */
    EnhancedVpcRouting: {
      propertyType: "param",
      presence: "optional",
      value: v.boolean(),
    },
    /**
     * Database settings by name, such as `search_path`. Deploy leaves the ones
     * that config doesn't set as they are.
     */
    ConfigParameters: {
      propertyType: "param",
      presence: "optional",
      value: v.record(v.string(), v.string()),
    },
    SecurityGroupIds: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.array(v.pipe(v.string(), v.startsWith("sg-"))),
        v.minLength(1),
      ),
    },
    /**
     * Subnets in two zones or more, and in three or more with
     * `EnhancedVpcRouting`.
     */
    SubnetIds: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.array(v.pipe(v.string(), v.startsWith("subnet-"))),
        v.minLength(2),
      ),
    },
    /** Whether the address can be reached from outside the VPC. */
    PubliclyAccessible: {
      propertyType: "param",
      presence: "optional",
      default: DEFAULTS.PubliclyAccessible,
      value: v.boolean(),
    },
    Port: {
      propertyType: "param",
      presence: "optional",
      default: DEFAULTS.Port,
      value: v.pipe(
        v.number(),
        v.integer(),
        v.check(isPort, "Expected a port in 5431-5455 or 8191-8215"),
      ),
    },
    /** `dualstack` needs subnets with IPv6 addresses. */
    IpAddressType: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(["ipv4", "dualstack"]),
    },
    /** The release track. Without it, AWS uses `current`. */
    TrackName: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.string(),
        v.maxLength(256),
        v.regex(/^[a-zA-Z0-9_]+$/, "Expected letters, digits and underscores"),
      ),
    },
    /** Whether AWS optimizes tables with extra compute, which costs more. */
    ExtraComputeForAutomaticOptimization: {
      propertyType: "param",
      presence: "optional",
      default: DEFAULTS.ExtraComputeForAutomaticOptimization,
      value: v.boolean(),
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      default: {},
      value: v.record(v.string(), v.string()),
    },
    WorkgroupArn: {
      propertyType: "computed",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
    WorkgroupId: {
      propertyType: "computed",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
    /** Where clients connect to. */
    Endpoint: {
      propertyType: "computed",
      presence: "required",
      value: v.object({ address: v.string(), port: v.number() }),
    },
  } as const);

/**
 * Untested. Replacement is disabled. The compute and the address of a namespace
 * of Redshift Serverless.
 *
 * Create fails when a workgroup has the name, and deploy doesn't take it over. A
 * delete keeps the data, which is in the namespace.
 *
 * Follows the blueprint `aws/redshift-serverless/workgroup` at version 1.0.0.
 */
export const RedshiftServerlessWorkgroup =
  redshiftServerlessWorkgroupSchema.defineOperations({
    create: async (params) => {
      const name = params.WorkgroupName;
      if (await findWorkgroup(name)) throw nameTaken(subjectOf(name));
      const { ConfigParameters: parameters } = params;
      try {
        await redshiftServerlessClient().createWorkgroup({
          workgroupName: name,
          namespaceName: params.NamespaceName,
          baseCapacity: params.BaseCapacity,
          maxCapacity: params.MaxCapacity,
          pricePerformanceTarget: params.PricePerformanceTarget,
          enhancedVpcRouting: params.EnhancedVpcRouting,
          configParameters: parameters && parameterList(parameters),
          securityGroupIds: params.SecurityGroupIds,
          subnetIds: params.SubnetIds,
          publiclyAccessible:
            params.PubliclyAccessible ?? DEFAULTS.PubliclyAccessible,
          port: params.Port,
          ipAddressType: params.IpAddressType,
          trackName: params.TrackName,
          extraComputeForAutomaticOptimization:
            params.ExtraComputeForAutomaticOptimization,
          tags: tagList(params.Tags, "key", "value"),
        });
      } catch (error) {
        throw mapToStandardCreateError(error, { known: matchError(error) });
      }
    },

    // The settings that can't change are left out, because a difference in them
    // would ask for another workgroup.
    read: async ({ WorkgroupName }, context, params) => {
      const live = await requireWorkgroup(WorkgroupName);
      settled(subjectOf(WorkgroupName), live.status, context);
      return {
        WorkgroupName,
        ...readParams(live, { ...DEFAULTS, ...withoutUndefined(params ?? {}) }),
        Tags: await readTags(live.workgroupArn),
        WorkgroupArn: live.workgroupArn,
        WorkgroupId: live.workgroupId,
        Endpoint: {
          address: live.endpoint.address,
          port: live.endpoint.port,
        },
      } as RedshiftServerlessWorkgroupReadResult;
    },

    update: async ({ WorkgroupName }, patch, params, state, context) =>
      keepContext(context, async () => {
        const subject = subjectOf(WorkgroupName);
        const live = await requireWorkgroup(WorkgroupName);
        assertOurs(subject, live.workgroupId, state.WorkgroupId);
        settled(subject, live.status, context);
        const wanted = {
          ...DEFAULTS,
          ...withoutUndefined(params),
          ...withoutUndefined(patch),
        };
        const read = readParams(live, wanted);
        const changed = SETTINGS.filter(
          (name) => name in patch && !sameValue(read[name], wanted[name]),
        );
        await sendInTurn(
          subject,
          inOrder(changed, wanted, live).map((name) =>
            updateRequest(WorkgroupName, name, wanted, live),
          ),
          wanted,
          read,
          context,
        );
        if ("Tags" in patch) {
          await writeTags(live.workgroupArn, wanted.Tags ?? {});
        }
      }),

    delete: async ({ WorkgroupName: workgroupName }, state, context) =>
      keepContext(context, async () => {
        const subject = subjectOf(workgroupName);
        const live = await findWorkgroup(workgroupName);
        if (!live) return;
        if (live.status === "DELETING") {
          throw waiting(`Redshift to delete the ${subject}`, context);
        }
        if (context?.deleting) {
          return assertApplied(subject, ["its deletion"], context);
        }
        assertOurs(
          subject,
          live.workgroupId,
          state.WorkgroupId,
          ResourceDeletionRefusedError,
        );
        settled(subject, live.status, context);
        await sendDelete(
          subject,
          context,
          () => redshiftServerlessClient().deleteWorkgroup({ workgroupName }),
          "Check the workgroup in Redshift, and destroy again.",
        );
      }),

    rejectChange: (previous, desired) =>
      desired &&
      rejectRemoval(previous, desired, RESETS, {
        PricePerformanceTarget: "Set its status to DISABLED to turn it off.",
      }),

    deriveParams: ({ config }) => {
      const { BaseCapacity: base, MaxCapacity: max } = config;
      if (base !== undefined && max !== undefined && max < base) {
        throw new Error("MaxCapacity must not be less than BaseCapacity.");
      }
      const names = Object.keys(config.ConfigParameters ?? {});
      if (names.includes(WLM) && names.some(isQueryLimit)) {
        throw new Error(
          `ConfigParameters can't have ${WLM} together with a limit for queries, such as max_query_execution_time.`,
        );
      }
      return {};
    },
  });

export type RedshiftServerlessWorkgroupInstance = InstanceType<
  typeof RedshiftServerlessWorkgroup
>;

const subjectOf = (name: string) => `workgroup ${name}`;

async function findWorkgroup(
  workgroupName: string,
): Promise<LiveWorkgroup | undefined> {
  const redshift = redshiftServerlessClient();
  try {
    return (await redshift.getWorkgroup({ workgroupName })).workgroup;
  } catch (error) {
    const known = matchError(error, redshift.getWorkgroup);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function requireWorkgroup(name: string): Promise<LiveWorkgroup> {
  const workgroup = await findWorkgroup(name);
  if (!workgroup) {
    throw new ResourceNotFoundError(`The ${subjectOf(name)} was not found`);
  }
  return workgroup;
}

/** The metrics of query monitoring all have a name such as `max_query_queue_time`. */
const isQueryLimit = (name: string) => name.startsWith("max_");

const parameterList = (parameters: Record<string, string>) =>
  Object.entries(parameters).map(([parameterKey, parameterValue]) => ({
    parameterKey,
    parameterValue,
  }));

const liveParameters = (live: LiveWorkgroup): Record<string, string> =>
  Object.fromEntries(
    (live.configParameters ?? []).flatMap(({ parameterKey, parameterValue }) =>
      parameterKey === undefined || parameterValue === undefined
        ? []
        : [[parameterKey, parameterValue]],
    ),
  );

/** Returns the live settings that config sets, in the form of config. */
function readParams(
  live: LiveWorkgroup,
  config: RedshiftServerlessWorkgroupUpdateParams,
) {
  return observedSettings<RedshiftServerlessWorkgroupUpdateParams>(
    SETTINGS,
    {
      BaseCapacity: live.baseCapacity,
      MaxCapacity: live.maxCapacity,
      PricePerformanceTarget:
        live.pricePerformanceTarget as RedshiftServerlessWorkgroupUpdateParams["PricePerformanceTarget"],
      EnhancedVpcRouting: live.enhancedVpcRouting,
      ConfigParameters: liveParameters(live),
      SecurityGroupIds: live.securityGroupIds,
      SubnetIds: live.subnetIds,
      PubliclyAccessible: live.publiclyAccessible,
      Port: live.port ?? live.endpoint.port,
      IpAddressType:
        live.ipAddressType as RedshiftServerlessWorkgroupUpdateParams["IpAddressType"],
      // AWS moves the workgroup to the track later.
      TrackName: live.pendingTrackName || live.trackName,
      ExtraComputeForAutomaticOptimization:
        live.extraComputeForAutomaticOptimization,
    },
    config,
  );
}

/**
 * Orders the changes so that the workgroup is valid after each one. Enhanced VPC
 * routing and IPv6 need more of the subnets, so they turn on after a change of
 * the subnets and off before it. The maximum capacity stays above the base.
 */
function inOrder(
  changed: Setting[],
  wanted: RedshiftServerlessWorkgroupUpdateParams,
  live: LiveWorkgroup,
): Setting[] {
  const raisesMax = (wanted.MaxCapacity ?? 0) >= live.baseCapacity;
  const place = (name: Setting) => {
    if (name === "MaxCapacity") return raisesMax ? 0 : 2;
    if (name === "BaseCapacity") return 1;
    if (name === "EnhancedVpcRouting") return wanted[name] ? 5 : 3;
    if (name === "IpAddressType") return wanted[name] === "ipv4" ? 3 : 5;
    return name === "SubnetIds" ? 4 : 6;
  };
  return [...changed].sort((a, b) => place(a) - place(b));
}

function updateRequest(
  workgroupName: string,
  name: Setting,
  wanted: RedshiftServerlessWorkgroupUpdateParams,
  live: LiveWorkgroup,
): Change {
  const input: Omit<UpdateWorkgroupInput, "workgroupName"> =
    name === "ConfigParameters"
      ? { configParameters: parametersToSend(wanted[name] ?? {}, live) }
      : { [name[0]!.toLowerCase() + name.slice(1)]: wanted[name] };
  return {
    params: [name],
    send: () =>
      redshiftServerlessClient().updateWorkgroup({ workgroupName, ...input }),
  };
}

/**
 * Adds the live parameters that config doesn't set, because AWS doesn't say
 * whether an update resets them. A limit for queries and the WLM configuration
 * exclude each other, so a live one gives way to the other kind in config.
 */
function parametersToSend(wanted: Record<string, string>, live: LiveWorkgroup) {
  const names = Object.keys(wanted);
  const kept = Object.entries(liveParameters(live)).filter(
    ([name]) =>
      !(name === WLM && names.some(isQueryLimit)) &&
      !(isQueryLimit(name) && names.includes(WLM)),
  );
  return parameterList({ ...Object.fromEntries(kept), ...wanted });
}
