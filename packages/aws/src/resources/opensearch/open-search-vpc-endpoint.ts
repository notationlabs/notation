// Checking level: untested
import { randomUUID } from "node:crypto";
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeVpcEndpointsOutput } from "@notation/blueprints-aws-opensearch";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { observedSettings } from "src/resources/utils/settings";
import { keepContext, waiting } from "src/resources/utils/wait";
import { amazonOpenSearchServiceClient } from "./client";
import {
  removedMessage,
  removedSetting,
  STALE_READS,
  waitsSince,
  withLive,
  type Context,
} from "./shared";

const vpcOptions = v.strictObject({
  SubnetIds: v.pipe(v.array(v.string()), v.minLength(1)),
  SecurityGroupIds: v.optional(v.pipe(v.array(v.string()), v.minLength(1))),
  EgressEnabled: v.optional(v.boolean()),
});

type VpcOptions = v.InferOutput<typeof vpcOptions>;

export type OpenSearchVpcEndpointSchema = {
  Key: { VpcEndpointId: string };
  CreateParams: { DomainArn: string; VpcOptions: VpcOptions };
  UpdateParams: { VpcOptions: VpcOptions };
  ReadResult: { Endpoint: string };
};

const openSearchVpcEndpoint = resource<OpenSearchVpcEndpointSchema>({
  type: "aws/opensearch/OpenSearchVpcEndpoint",
  provider: "@notation/aws/resources/opensearch",
  deletes: "network access through the endpoint",
  untested: true,
  // The network interfaces of the endpoint use these.
  blocksDeleteOf: ["aws/ec2/EC2Subnet", "aws/ec2/EC2SecurityGroup"],
});

const openSearchVpcEndpointSchema = openSearchVpcEndpoint.defineSchema({
  VpcEndpointId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The ARN of a domain in the same Region that is itself in a VPC. */
  DomainArn: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^arn:aws[a-z-]*:[a-z]+:[a-z0-9-]+:[0-9]+:domain\/[a-z0-9-]+$/,
        "Expected the ARN of an OpenSearch Service domain",
      ),
    ),
  },
  /** The subnets and security groups of the endpoint. */
  VpcOptions: {
    propertyType: "param",
    presence: "required",
    value: vpcOptions,
  },
  /** The host name that clients in the VPC connect to. */
  Endpoint: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

/**
 * Untested. Replacement is disabled. A private endpoint in a VPC for an
 * OpenSearch Service domain.
 *
 * Follows the blueprint `aws/opensearch/vpc-endpoint` at version 1.0.0.
 */
export const OpenSearchVpcEndpoint =
  openSearchVpcEndpointSchema.defineOperations({
    create: async (params, context) => {
      // With the same token, AWS answers a repeated request with the endpoint
      // that the first one made.
      const ClientToken =
        typeof context?.token === "string" ? context.token : randomUUID();
      const client = amazonOpenSearchServiceClient();
      let id: string | undefined;
      try {
        const output = await client.createVpcEndpoint({
          DomainArn: params.DomainArn,
          VpcOptions: params.VpcOptions,
          ClientToken,
        });
        id = output.VpcEndpoint?.VpcEndpointId;
      } catch (error) {
        if (
          awsCallMayHaveTakenEffect(error) &&
          Number(context?.waits ?? 0) < REPEATS
        ) {
          throw waiting("AWS to confirm the new VPC endpoint", context, {
            token: ClientToken,
          });
        }
        const known = matchError(error, client.createVpcEndpoint);
        throw mapToStandardCreateError(error, { known });
      }
      if (!id) {
        throw new Error(
          "AWS returned no ID for the new VPC endpoint. Look for it in OpenSearch Service, and delete it before you deploy again.",
        );
      }
      return { VpcEndpointId: id };
    },

    // DomainArn is left out, because it can't change.
    read: async (key, context, params) => {
      const live = await readEndpoint(key.VpcEndpointId);
      if (live.Status === "CREATE_FAILED") {
        throw new Error(
          `AWS couldn't create the VPC endpoint ${key.VpcEndpointId}. Check its subnets, security groups and permissions. Then delete it in OpenSearch Service and deploy again.`,
        );
      }
      if (CHANGING.includes(live.Status ?? "")) {
        throw waiting(`the VPC endpoint, which is ${live.Status}`, context);
      }
      return {
        ...key,
        VpcOptions: optionsOf(live),
        ...observedSettings(
          ["VpcOptions"],
          { VpcOptions: optionsOf(live) },
          params && { VpcOptions: params.VpcOptions },
        ),
        Endpoint: live.Endpoint,
      };
    },

    update: async ({ VpcEndpointId }, _patch, params, _state, context) =>
      keepContext(context, async () => {
        const live = await readEndpoint(VpcEndpointId);
        if (CHANGING.includes(live.Status ?? "")) {
          throw waiting(`the VPC endpoint, which is ${live.Status}`, context);
        }
        const wanted = withLive(optionsOf(live), params.VpcOptions);
        const { VpcOptions } = observedSettings(
          ["VpcOptions"],
          { VpcOptions: optionsOf(live) },
          { VpcOptions: wanted },
        );
        const applied =
          sameValue(VpcOptions, wanted) && live.Status !== "UPDATE_FAILED";
        if (applied) return;
        if (context?.sentAt === undefined) {
          const client = amazonOpenSearchServiceClient();
          try {
            await client.updateVpcEndpoint({
              VpcEndpointId,
              VpcOptions: wanted,
            });
          } catch (error) {
            throw mapToStandardError(error);
          }
          throw waiting("AWS to update the VPC endpoint", context, {
            sentAt: Number(context?.waits ?? 0),
          });
        }
        // An earlier update can have left this state.
        if (
          live.Status === "UPDATE_FAILED" &&
          waitsSince(context, "sentAt") > STALE_READS
        ) {
          throw new Error(
            `AWS couldn't update the VPC endpoint ${VpcEndpointId}. Check its subnets and security groups, then deploy again.`,
          );
        }
        throw waiting("AWS to update the VPC endpoint", context);
      }),

    delete: async ({ VpcEndpointId }, _state, context) =>
      keepContext(context, async () => {
        const live = await findEndpoint(VpcEndpointId);
        if (!live) return;
        if (live.Status !== "DELETING" && context?.sentAt === undefined) {
          const client = amazonOpenSearchServiceClient();
          try {
            await client.deleteVpcEndpoint({ VpcEndpointId });
          } catch (error) {
            const known = matchError(error, client.deleteVpcEndpoint);
            if (known?.kind === "not found") return;
            throw mapToStandardError(error, { known });
          }
          throw waiting("AWS to delete the VPC endpoint", context, {
            sentAt: Number(context?.waits ?? 0),
          });
        }
        if (
          live.Status === "DELETE_FAILED" &&
          waitsSince(context, "sentAt") > STALE_READS
        ) {
          throw new Error(
            `AWS couldn't delete the VPC endpoint ${VpcEndpointId}. Check it in OpenSearch Service, then try again.`,
          );
        }
        throw waiting("AWS to delete the VPC endpoint", context);
      }),

    rejectChange: (previous, desired) => {
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const removed = removedSetting(
        previous.VpcOptions,
        desired.VpcOptions,
        "VpcOptions",
      );
      return removed && removedMessage(removed);
    },
  });

export type OpenSearchVpcEndpointInstance = InstanceType<
  typeof OpenSearchVpcEndpoint
>;

type LiveEndpoint = NonNullable<
  DescribeVpcEndpointsOutput["VpcEndpoints"]
>[number];

const CHANGING = ["CREATING", "UPDATING", "DELETING"];

/** How often a create repeats its request when no answer arrives. */
const REPEATS = 5;

/** The live options that a request can send. */
const optionsOf = ({ VpcOptions }: LiveEndpoint): VpcOptions => ({
  SubnetIds: VpcOptions?.SubnetIds ?? [],
  ...(VpcOptions?.SecurityGroupIds?.length && {
    SecurityGroupIds: VpcOptions.SecurityGroupIds,
  }),
  ...(VpcOptions?.EgressEnabled !== undefined && {
    EgressEnabled: VpcOptions.EgressEnabled,
  }),
});

async function findEndpoint(id: string): Promise<LiveEndpoint | undefined> {
  let output: DescribeVpcEndpointsOutput;
  try {
    output = await amazonOpenSearchServiceClient().describeVpcEndpoints({
      VpcEndpointIds: [id],
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
  const live = output.VpcEndpoints?.find((entry) => entry.VpcEndpointId === id);
  if (live) return live;
  const failure = output.VpcEndpointErrors?.find(
    (entry) => entry.VpcEndpointId === id,
  );
  // Only this code proves that the endpoint doesn't exist.
  if (failure?.ErrorCode === "ENDPOINT_NOT_FOUND") return undefined;
  throw new Error(
    `AWS couldn't read the VPC endpoint ${id}: ${failure?.ErrorCode ?? "no answer for it"} ${failure?.ErrorMessage ?? ""}`,
  );
}

async function readEndpoint(id: string): Promise<LiveEndpoint> {
  const live = await findEndpoint(id);
  if (!live) throw new ResourceNotFoundError("The VPC endpoint was not found");
  return live;
}
