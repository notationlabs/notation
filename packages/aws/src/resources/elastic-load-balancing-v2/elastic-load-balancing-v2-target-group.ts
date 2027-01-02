// Checking level: standard
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type { DescribeTargetGroupsOutput } from "@notation/blueprints-aws-elastic-load-balancing-v2";
import { optionalPackage } from "src/resources/utils/optional-package";
import { mapToStandardError } from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { tagList } from "src/resources/utils/tags";
import { elasticLoadBalancingV2Client } from "./client";
import {
  attributeList,
  attributesValue,
  change,
  changedAttributes,
  configureNew,
  createdArn,
  createError,
  observedAttributes,
  onlyArn,
  readAttributes,
  readOrMissing,
  readTags,
  rejectAttributeRemoval,
  removedParam,
  setTags,
  type Attributes,
} from "./shared";

const values = (
  await optionalPackage(
    "elastic-load-balancing-v2",
    () =>
      import("@notation/blueprints-aws-elastic-load-balancing-v2/target-group"),
  )
).values;

export type ElasticLoadBalancingV2TargetGroupKey = {
  TargetGroupArn: string;
};

export type ElasticLoadBalancingV2TargetGroupCreateParams = {
  TargetGroupName: string;
  Protocol?: (typeof values)["Protocol"][number];
  ProtocolVersion?: string;
  Port?: number;
  VpcId?: string;
  HealthCheckProtocol?: (typeof values)["HealthCheckProtocol"][number];
  HealthCheckPort?: string;
  HealthCheckEnabled?: boolean;
  HealthCheckPath?: string;
  HealthCheckIntervalSeconds?: number;
  HealthCheckTimeoutSeconds?: number;
  HealthyThresholdCount?: number;
  UnhealthyThresholdCount?: number;
  Matcher?: v.InferOutput<
    (typeof elasticLoadBalancingV2TargetGroupItems)["Matcher"]["value"]
  >;
  TargetType?: (typeof values)["TargetType"][number];
  /**
   * The attributes to set, such as `deregistration_delay.timeout_seconds` or
   * `stickiness.enabled`. Deploy leaves every other attribute as it is.
   */
  Attributes?: Attributes;
  Tags?: Record<string, string>;
  IpAddressType?: (typeof values)["IpAddressType"][number];
  TargetControlPort?: number;
  QuicCidEncryptionEnabled?: boolean;
};

export type ElasticLoadBalancingV2TargetGroupUpdateParams = {
  HealthCheckProtocol?: (typeof values)["HealthCheckProtocol"][number];
  HealthCheckPort?: string;
  HealthCheckEnabled?: boolean;
  HealthCheckPath?: string;
  HealthCheckIntervalSeconds?: number;
  HealthCheckTimeoutSeconds?: number;
  HealthyThresholdCount?: number;
  UnhealthyThresholdCount?: number;
  Matcher?: v.InferOutput<
    (typeof elasticLoadBalancingV2TargetGroupItems)["Matcher"]["value"]
  >;
  /**
   * The attributes to set, such as `deregistration_delay.timeout_seconds` or
   * `stickiness.enabled`. Deploy leaves every other attribute as it is.
   */
  Attributes?: Attributes;
  Tags?: Record<string, string>;
};

export type ElasticLoadBalancingV2TargetGroupReadResult = {};

export type ElasticLoadBalancingV2TargetGroupSchema = {
  Key: ElasticLoadBalancingV2TargetGroupKey;
  CreateParams: ElasticLoadBalancingV2TargetGroupCreateParams;
  UpdateParams: ElasticLoadBalancingV2TargetGroupUpdateParams;
  ReadResult: ElasticLoadBalancingV2TargetGroupReadResult;
};

const elasticLoadBalancingV2TargetGroup =
  resource<ElasticLoadBalancingV2TargetGroupSchema>({
    type: "aws/elastic-load-balancing-v2/ElasticLoadBalancingV2TargetGroup",
    provider: "@notation/aws/resources/elastic-load-balancing-v2",
    deletes: "target registrations and attributes",
  });

const elasticLoadBalancingV2TargetGroupItems = {
  /** The Amazon Resource Name (ARN) of the target group. */
  TargetGroupArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The name of the target group.
   *
   * Constraint: At most 32 alphanumeric characters or hyphens, without leading or trailing hyphens.
   */
  TargetGroupName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(new RegExp("^(?!-)[A-Za-z0-9-]{1,32}(?<!-)$")),
    ),
  },
  /** The protocol to use for routing traffic to the targets. */
  Protocol: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.Protocol),
  },
  /** [HTTP/HTTPS protocol] The protocol version. */
  ProtocolVersion: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /**
   * The port on which the targets receive traffic.
   *
   * Constraint: 1 to 65535
   */
  Port: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.number(), v.integer()),
  },
  /** The identifier of the virtual private cloud (VPC). */
  VpcId: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** The protocol the load balancer uses when performing health checks on targets. */
  HealthCheckProtocol: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.HealthCheckProtocol),
  },
  /** The port the load balancer uses when performing health checks on targets. */
  HealthCheckPort: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** Indicates whether health checks are enabled. */
  HealthCheckEnabled: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /**
   * [HTTP/HTTPS health checks] The destination for health checks on the targets.
   *
   * Constraint: 1 to 1024 characters
   */
  HealthCheckPath: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /**
   * The approximate amount of time, in seconds, between health checks of an individual target.
   *
   * Constraint: 5 to 300
   */
  HealthCheckIntervalSeconds: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer()),
  },
  /**
   * The amount of time, in seconds, during which no response from a target means a failed health check.
   *
   * Constraint: 2 to 120
   */
  HealthCheckTimeoutSeconds: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer()),
  },
  /**
   * The number of consecutive health check successes required before considering a target healthy.
   *
   * Constraint: 2 to 10
   */
  HealthyThresholdCount: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer()),
  },
  /**
   * The number of consecutive health check failures required before considering a target unhealthy.
   *
   * Constraint: 2 to 10
   */
  UnhealthyThresholdCount: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer()),
  },
  /** [HTTP/HTTPS health checks] The HTTP or gRPC codes to use when checking for a successful response from a target. */
  Matcher: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      /** For Application Load Balancers, you can specify values between 200 and 499, with the default value being 200. */
      HttpCode: v.optional(v.string()),
      /** You can specify values between 0 and 99. */
      GrpcCode: v.optional(v.string()),
    }),
  },
  /** The type of target that you must specify when registering targets with this target group. */
  TargetType: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.TargetType),
  },
  /** The attributes to set, by key. Deploy leaves every other one as it is. */
  Attributes: {
    propertyType: "param",
    presence: "optional",
    value: attributesValue,
  },
  /**
   * The tags to assign to the target group.
   *
   * Constraint: at least 1 entries
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** The IP address type. */
  IpAddressType: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.IpAddressType),
  },
  /**
   * The port on which the target control agent and application load balancer exchange management traffic for the target optimizer feature.
   *
   * Constraint: 1 to 65535
   */
  TargetControlPort: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.number(), v.integer()),
  },
  /** Specifies whether to enable QUIC connection ID encryption for the target group. */
  QuicCidEncryptionEnabled: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
  },
} as const;

const NAME = "ElasticLoadBalancingV2TargetGroup";

const HEALTH_CHECK = [
  "HealthCheckProtocol",
  "HealthCheckPort",
  "HealthCheckEnabled",
  "HealthCheckPath",
  "HealthCheckIntervalSeconds",
  "HealthCheckTimeoutSeconds",
  "HealthyThresholdCount",
  "UnhealthyThresholdCount",
  "Matcher",
] as const;

const healthCheck = (
  values: Pick<
    ElasticLoadBalancingV2TargetGroupUpdateParams,
    (typeof HEALTH_CHECK)[number]
  >,
) => ({
  HealthCheckProtocol: values.HealthCheckProtocol,
  HealthCheckPort: values.HealthCheckPort,
  HealthCheckEnabled: values.HealthCheckEnabled,
  HealthCheckPath: values.HealthCheckPath,
  HealthCheckIntervalSeconds: values.HealthCheckIntervalSeconds,
  HealthCheckTimeoutSeconds: values.HealthCheckTimeoutSeconds,
  HealthyThresholdCount: values.HealthyThresholdCount,
  UnhealthyThresholdCount: values.UnhealthyThresholdCount,
  Matcher: values.Matcher,
});

const cannotReset = (param: string) =>
  `Notation can't reset ${param} of a target group to its default. Set the value that you want instead of removing it.`;

/**
 * Backend targets with a shared protocol, traffic port, and health check
 * configuration. Deploy looks for a resource with the same TargetGroupName
 * before it creates one, and refuses to take it over. If someone else creates
 * it between the search and the create, with the same settings, AWS returns
 * theirs and deploy takes it over.
 *
 * Follows the blueprint `aws/elastic-load-balancing-v2/target-group` at version 1.0.0.
 */
export const ElasticLoadBalancingV2TargetGroup =
  elasticLoadBalancingV2TargetGroup
    .defineSchema(elasticLoadBalancingV2TargetGroupItems)
    .defineOperations({
      create: async (params, context) => {
        const client = elasticLoadBalancingV2Client();
        const TargetGroupArn =
          createdArn(context) ?? (await createTargetGroup(params, context));
        const { Attributes } = params;
        if (Attributes && Object.keys(Attributes).length > 0) {
          await configureNew(TargetGroupArn, context, {
            configure: () =>
              client.modifyTargetGroupAttributes({
                TargetGroupArn,
                Attributes: attributeList(Attributes),
              }),
            delete: () => client.deleteTargetGroup({ TargetGroupArn }),
          });
        }
        return { TargetGroupArn };
      },

      read: async (key, _context, params) => ({
        ...key,
        ...healthCheck(await describe(key)),
        ...(params?.Attributes && {
          Attributes: observedAttributes(
            await liveAttributes(key),
            params.Attributes,
          ),
        }),
        Tags: await readTags(NAME, key.TargetGroupArn),
      }),

      update: async (key, patch, params) => {
        const removed = HEALTH_CHECK.find(
          (name) => name in patch && params[name] === undefined,
        );
        if (removed) throw new Error(cannotReset(removed));
        const client = elasticLoadBalancingV2Client();
        if (HEALTH_CHECK.some((name) => name in patch)) {
          await change(() =>
            client.modifyTargetGroup({ ...key, ...healthCheck(params) }),
          );
        }
        if ("Attributes" in patch) {
          const Attributes = attributeList(
            changedAttributes(
              await liveAttributes(key),
              params.Attributes ?? {},
            ),
          );
          if (Attributes.length > 0) {
            await change(() =>
              client.modifyTargetGroupAttributes({ ...key, Attributes }),
            );
          }
        }
        if ("Tags" in patch) {
          await setTags(NAME, key.TargetGroupArn, params.Tags ?? {});
        }
      },

      delete: async ({ TargetGroupArn }) => {
        try {
          await elasticLoadBalancingV2Client().deleteTargetGroup({
            TargetGroupArn,
          });
        } catch (error) {
          const known = matchError(error);
          if (known?.kind === "not found") return;
          if (errorMetadata(error)?.status === 404) return;
          throw mapToStandardError(error, { known });
        }
      },

      rejectChange: (previous, desired, { replace }) => {
        if (replace) {
          return `Replacing this ${NAME} would delete its target registrations and attributes.`;
        }
        if (!desired || isUnknownAfterApply(desired)) return undefined;
        const removed = removedParam(previous, desired, HEALTH_CHECK);
        if (removed) return cannotReset(removed);
        return rejectAttributeRemoval(previous, desired);
      },
    });

export type ElasticLoadBalancingV2TargetGroupInstance = InstanceType<
  typeof ElasticLoadBalancingV2TargetGroup
>;

type Live = NonNullable<DescribeTargetGroupsOutput["TargetGroups"]>[number];

async function createTargetGroup(
  params: ElasticLoadBalancingV2TargetGroupCreateParams,
  context: ResourceOperationContext | undefined,
): Promise<string> {
  const name = params.TargetGroupName;
  if (await nameIsTaken(name)) {
    throw new Error(
      `Refusing to take over an existing ${NAME} with the same TargetGroupName. An interrupted deploy can have made the target group ${name}. If it is yours and nothing uses it, delete it and deploy again. Otherwise, choose another name.`,
    );
  }
  let output;
  try {
    output = await elasticLoadBalancingV2Client().createTargetGroup({
      Name: name,
      Protocol: params.Protocol,
      ProtocolVersion: params.ProtocolVersion,
      Port: params.Port,
      VpcId: params.VpcId,
      ...healthCheck(params),
      TargetType: params.TargetType,
      IpAddressType: params.IpAddressType,
      TargetControlPort: params.TargetControlPort,
      QuicCidEncryptionEnabled: params.QuicCidEncryptionEnabled,
      Tags: tagList(params.Tags, "Key", "Value"),
    });
  } catch (error) {
    throw createError(error, context);
  }
  return onlyArn(
    "target group",
    output.TargetGroups?.map((group) => group.TargetGroupArn),
  );
}

async function nameIsTaken(name: string): Promise<boolean> {
  try {
    const { TargetGroups } =
      await elasticLoadBalancingV2Client().describeTargetGroups({
        Names: [name],
      });
    return Boolean(
      TargetGroups?.some((group) => group.TargetGroupName === name),
    );
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "not found") return false;
    throw mapToStandardError(error, { known });
  }
}

async function describe(
  key: ElasticLoadBalancingV2TargetGroupKey,
): Promise<Live> {
  const group = await readOrMissing(NAME, () =>
    findEntry(
      async (Marker) => {
        const page = await elasticLoadBalancingV2Client().describeTargetGroups({
          TargetGroupArns: [key.TargetGroupArn],
          Marker,
        });
        return { entries: page.TargetGroups, next: page.NextMarker };
      },
      (entry) => [entry.TargetGroupArn],
      [key.TargetGroupArn],
    ),
  );
  if (!group) throw new ResourceNotFoundError(`${NAME} was not found`);
  return group;
}

const liveAttributes = (key: ElasticLoadBalancingV2TargetGroupKey) =>
  readAttributes(NAME, () =>
    elasticLoadBalancingV2Client().describeTargetGroupAttributes(key),
  );
