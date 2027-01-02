// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateGatewayInput,
  UpdateGatewayInput,
  DescribeGatewayOutput,
} from "@notation/blueprints-aws-ecs";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { ecsClient } from "src/resources/ecs/client";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { findEntry } from "src/resources/utils/find-entry";
import { replaceTags, tagList, tagsOfList } from "src/resources/utils/tags";

const values = (
  await optionalPackage(
    "ecs",
    () => import("@notation/blueprints-aws-ecs/gateway"),
  )
).values;

export type ECSGatewayKey = {
  GatewayArn: string;
};

export type ECSGatewayCreateParams = {
  GatewayName: string;
  Scheme?: (typeof values)["configuration.hostSharedAlb.scheme"][number];
  Subnets?: string[];
  IpAddressType?: (typeof values)["configuration.hostSharedAlb.networkConfiguration.ipAddressType"][number];
  InfrastructureRoleArn: string;
  DeletionProtection?: boolean;
  Configuration: v.InferOutput<
    (typeof ecsGatewayItems)["Configuration"]["value"]
  >;
  Tags?: Record<string, string>;
  PropagateTags?: (typeof values)["propagateTags"][number];
};

export type ECSGatewayUpdateParams = {
  InfrastructureRoleArn: string;
  DeletionProtection?: boolean;
  Configuration: v.InferOutput<
    (typeof ecsGatewayItems)["Configuration"]["value"]
  >;
  Tags?: Record<string, string>;
  PropagateTags?: (typeof values)["propagateTags"][number];
};

export type ECSGatewayReadResult = {
  AccessType?: (typeof values)["accessType"][number];
};

export type ECSGatewaySchema = {
  Key: ECSGatewayKey;
  CreateParams: ECSGatewayCreateParams;
  UpdateParams: ECSGatewayUpdateParams;
  ReadResult: ECSGatewayReadResult;
};

const ecsGateway = resource<ECSGatewaySchema>({
  type: "aws/ecs/ECSGateway",
  provider: "@notation/aws/resources/ecs",
  deletes: false,
  untested: true,
});

const ecsGatewayItems = {
  /** The Amazon Resource Name (ARN) of the gateway. */
  GatewayArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The name for the gateway. */
  GatewayName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /**
   * Specifies whether the load balancers the gateway manages are internet-facing or internal. ECS makes them internet-facing by default.
   *
   * ECS can't change it, and deploy can't detect a change made outside Notation.
   */
  Scheme: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values["configuration.hostSharedAlb.scheme"]),
  },
  /**
   * The IDs of the subnets for the load balancers that the gateway manages. By default those of the default VPC.
   *
   * ECS can't change them, and deploy can't detect a change made outside Notation.
   */
  Subnets: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.array(v.string()), v.minLength(1)),
  },
  /**
   * The IP address type for the load balancers that the gateway manages. By default dualstack.
   *
   * ECS can't change it, and deploy can't detect a change made outside Notation.
   */
  IpAddressType: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(
      values["configuration.hostSharedAlb.networkConfiguration.ipAddressType"],
    ),
  },
  /** The Amazon Resource Name (ARN) of the IAM role that the gateway assumes to create and manage infrastructure on your behalf. */
  InfrastructureRoleArn: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /**
   * Specifies whether to enable deletion protection for the gateway.
   *
   * Default: `true`.
   */
  DeletionProtection: {
    propertyType: "param",
    presence: "optional",
    default: true,
    value: v.boolean(),
  },
  /** The type-specific configuration for the gateway. */
  Configuration: {
    propertyType: "param",
    presence: "required",
    value: v.strictObject({
      /** The configuration for a host-based, shared Application Load Balancer gateway. */
      hostSharedAlb: v.strictObject({
        /** The network configuration for the load balancers that the gateway manages. */
        networkConfiguration: v.optional(
          v.strictObject({
            /** The ID of a security group that you provide to control inbound traffic to the load balancers that the gateway manages. */
            inboundSecurityGroup: v.string(),
          }),
        ),
        /** The Amazon Resource Name (ARN) of the WAF web ACL to associate with the load balancers that the gateway manages. */
        webACLArn: v.optional(v.string()),
        /** The access log configuration for the load balancers that the gateway manages. */
        accessLogs: v.optional(
          v.object({
            /** The destination where access logs are delivered. */
            destination: v.optional(
              v.strictObject({
                /** The Amazon S3 destination for access logs. */
                s3: v.object({
                  /** The name of the Amazon S3 bucket where access logs are delivered. */
                  bucket: v.string(),
                  /** The object key prefix for the access logs in the Amazon S3 bucket. */
                  prefix: v.optional(v.string()),
                }),
              }),
            ),
          }),
        ),
        /** The maximum number of Application Load Balancers that the gateway manages. */
        maxAlbCount: v.optional(v.pipe(v.number(), v.integer())),
        /** The desync mitigation mode for the load balancers that the gateway manages, which determines how the load balancers handle requests that might pose a security risk. */
        httpDesync: v.optional(
          v.picklist(values["configuration.hostSharedAlb.httpDesync"]),
        ),
        /** The rules that route test traffic for progressive deployments. */
        testTrafficRules: v.optional(
          v.object({
            /** The header-based rule that identifies test traffic. */
            header: v.optional(
              v.object({
                /** The name of the header to match for test traffic routing. */
                name: v.string(),
                /** The header values to match for test traffic routing. */
                values: v.array(v.string()),
              }),
            ),
          }),
        ),
      }),
    }),
  },
  /**
   * The metadata that you apply to the gateway to help you categorize and organize it.
   *
   * Constraint: 0 to 50 entries
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /**
   * Specifies whether to propagate the tags from the gateway to the infrastructure that the gateway manages.
   *
   * Default: `GATEWAY`.
   */
  PropagateTags: {
    propertyType: "param",
    presence: "optional",
    default: "GATEWAY",
    value: v.picklist(values.propagateTags),
  },
  /** Specifies whether the gateway is publicly accessible (PUBLIC) or private (PRIVATE). */
  AccessType: {
    propertyType: "computed",
    presence: "optional",
    value: v.picklist(values.accessType),
  },
} as const;

const createRequest = (params: ECSGatewayCreateParams): CreateGatewayInput => {
  const { hostSharedAlb } = params.Configuration;
  const network = {
    ...hostSharedAlb.networkConfiguration,
    ...(params.Subnets && { subnets: params.Subnets }),
    ...(params.IpAddressType && { ipAddressType: params.IpAddressType }),
  };
  return {
    name: params.GatewayName,
    infrastructureRoleArn: params.InfrastructureRoleArn,
    deletionProtection: params.DeletionProtection,
    configuration: {
      hostSharedAlb: {
        ...hostSharedAlb,
        ...(params.Scheme && { scheme: params.Scheme }),
        ...(Object.keys(network).length > 0 && {
          networkConfiguration: network,
        }),
      },
    },
    propagateTags: params.PropagateTags,
    tags: tagList(params.Tags, "key", "value"),
  };
};

/** An update takes all settings, except those that only the create can set. */
const updateRequest = (
  key: ECSGatewayKey,
  params: ECSGatewayUpdateParams,
): UpdateGatewayInput => ({
  gateway: key.GatewayArn,
  infrastructureRoleArn: params.InfrastructureRoleArn,
  deletionProtection: params.DeletionProtection,
  configuration: params.Configuration,
  propagateTags: params.PropagateTags,
});

const keyRequest = (key: ECSGatewayKey) => ({ gateway: key.GatewayArn });

type Gateway = NonNullable<DescribeGatewayOutput["gateway"]>;

/**
 * Leaves out what the config can't contain, and the defaults of what it
 * doesn't set, so that deploy doesn't take them for drift.
 */
function readConfiguration(
  configuration: Gateway["configuration"],
  desired: Partial<ECSGatewayCreateParams> | undefined,
) {
  const alb = configuration?.hostSharedAlb;
  if (!alb) return configuration;
  const {
    networkConfiguration,
    scheme,
    port,
    protocol,
    currentAlbCount,
    maxAlbCount,
    httpDesync,
    ...settings
  } = alb;
  const set = desired?.Configuration?.hostSharedAlb;
  const isDefaultCount = set?.maxAlbCount === undefined && maxAlbCount === 10;
  const isDefaultDesync =
    set?.httpDesync === undefined && httpDesync === "defensive";
  const inboundSecurityGroup = networkConfiguration?.inboundSecurityGroup;
  return {
    hostSharedAlb: {
      ...settings,
      ...(maxAlbCount !== undefined && !isDefaultCount && { maxAlbCount }),
      ...(httpDesync !== undefined && !isDefaultDesync && { httpDesync }),
      ...(inboundSecurityGroup && {
        networkConfiguration: { inboundSecurityGroup },
      }),
    },
  };
}

/** Names what ECS couldn't update. It goes on with the other load balancers. */
function updateFailure({ statusReason, failures = [] }: Gateway): Error {
  const details = failures.flatMap(({ arn, errors = [] }) =>
    errors.map(
      ({ operation, code, message }) =>
        `${operation} of ${arn} failed with ${code}: ${message}`,
    ),
  );
  return new Error(
    [
      "ECS couldn't update every load balancer of the ECSGateway. Fix the cause and deploy again.",
      statusReason,
      ...details,
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

const readParams = (
  output: DescribeGatewayOutput,
  desired: Partial<ECSGatewayCreateParams> | undefined,
) => ({
  InfrastructureRoleArn: output.gateway?.infrastructureRoleArn,
  DeletionProtection: output.gateway?.deletionProtection,
  Configuration: readConfiguration(output.gateway?.configuration, desired),
  PropagateTags: output.gateway?.propagateTags,
  AccessType: output.gateway?.accessType,
});

const findExisting = async (params: ECSGatewayCreateParams) => {
  const ecs = ecsClient();
  try {
    return await findEntry(
      async (token) => {
        const page = await ecs.listGateways({ nextToken: token });
        return { entries: page.gateways, next: page.nextToken };
      },
      (entry) => [entry.name],
      [params.GatewayName],
    );
  } catch (error) {
    const known = matchError(error, ecs.listGateways);
    throw mapToStandardError(error, { known });
  }
};

const readOutput = async (key: ECSGatewayKey) => {
  let output: DescribeGatewayOutput | undefined;
  const ecs = ecsClient();
  try {
    output = await ecs.describeGateway(keyRequest(key));
  } catch (error) {
    const known = matchError(error, ecs.describeGateway);
    if (known?.kind !== "not found") {
      throw mapToStandardError(error, { known });
    }
  }
  if (!output || ["DELETED"].includes(String(output.gateway?.status))) {
    throw new ResourceNotFoundError("ECSGateway was not found");
  }
  return output;
};

/**
 * Untested. Replacement is disabled. Manages shared load balancers and ingress
 * routes for ECS services. Deploy looks for a resource with the same
 * GatewayName before it creates one, and refuses to take it over. If someone
 * else creates it between the search and the create, deploy takes it over or
 * overwrites it.
 *
 * Follows the blueprint `aws/ecs/gateway` at version 1.0.0.
 */
export const ECSGateway = ecsGateway
  .defineSchema(ecsGatewayItems)
  .defineOperations({
    create: async (params) => {
      if (await findExisting(params)) {
        throw new Error(
          "Refusing to take over an existing ECSGateway with the same GatewayName.",
        );
      }
      const ecs = ecsClient();
      try {
        const output = await ecs.createGateway(createRequest(params));
        if (
          output == null ||
          output.gatewayArn == null ||
          output.gatewayArn === ""
        ) {
          throw new Error(
            "Create did not return GatewayArn. Check the provider before retrying.",
          );
        }
        return { GatewayArn: output.gatewayArn };
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key, _context, params) => {
      const output = await readOutput(key);
      return {
        ...key,
        ...readParams(output, params),
        Tags: tagsOfList(output.gateway?.tags, "key", "value"),
      };
    },

    update: async (key, patch, params, _state, context) =>
      keepContext(context, async () => {
        const ecs = ecsClient();
        if (Object.keys(patch).some((name) => name !== "Tags")) {
          if (context?.updated) {
            const output = await readOutput(key);
            if (output.gateway?.status === "UPDATE_FAILED") {
              throw updateFailure(output.gateway);
            }
            checkState(
              "ECSGateway",
              output.gateway?.status,
              { changing: ["UPDATE_IN_PROGRESS"], failed: [] },
              context,
            );
          } else {
            try {
              await ecs.updateGateway(updateRequest(key, params));
            } catch (error) {
              throw mapToStandardError(error);
            }
            throw waiting("the service to update ECSGateway", context, {
              updated: true,
            });
          }
        }
        if (!("Tags" in patch)) return;
        const output = await readOutput(key);
        const target = key.GatewayArn;
        const current = tagsOfList(output.gateway?.tags, "key", "value");
        try {
          await replaceTags(current, params.Tags ?? {}, {
            untag: (keys) =>
              ecs.untagResource({ resourceArn: target, tagKeys: keys }),
            tag: (tags) =>
              ecs.tagResource({
                resourceArn: target,
                tags: tagList(tags, "key", "value") ?? [],
              }),
          });
        } catch (error) {
          throw mapToStandardError(error);
        }
      }),

    delete: async (key) => {
      const ecs = ecsClient();
      try {
        await ecs.deleteGateway(keyRequest(key));
      } catch (error) {
        const known = matchError(error, ecs.deleteGateway);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  });

export type ECSGatewayInstance = InstanceType<typeof ECSGateway>;
