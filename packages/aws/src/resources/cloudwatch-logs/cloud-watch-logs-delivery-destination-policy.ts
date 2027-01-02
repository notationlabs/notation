// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import {
  observedPolicy,
  parsePolicy,
  policyDocument,
  type PolicyDocument,
} from "src/resources/utils/policy-document";
import { CloudWatchLogsDeliveryDestination } from "./cloud-watch-logs-delivery-destination";

export type CloudWatchLogsDeliveryDestinationPolicyKey = {
  DeliveryDestinationName: string;
};

export type CloudWatchLogsDeliveryDestinationPolicyUpdateParams = {
  DeliveryDestinationPolicy: PolicyDocument;
};

export type CloudWatchLogsDeliveryDestinationPolicySchema = {
  Key: CloudWatchLogsDeliveryDestinationPolicyKey;
  CreateParams: CloudWatchLogsDeliveryDestinationPolicyKey &
    CloudWatchLogsDeliveryDestinationPolicyUpdateParams;
  UpdateParams: CloudWatchLogsDeliveryDestinationPolicyUpdateParams;
  ReadResult: {};
};

const cloudWatchLogsDeliveryDestinationPolicy =
  resource<CloudWatchLogsDeliveryDestinationPolicySchema>({
    type: "aws/cloudwatch-logs/CloudWatchLogsDeliveryDestinationPolicy",
    provider: "@notation/aws/resources",
    deletes: false,
    untested: true,
    // PutDeliveryDestinationPolicy replaces a policy, whoever wrote it.
    requireCreateResult: true,
    // The blueprint doesn't say how soon a read has a new policy.
    readLagsCreate: true,
    // The policy belongs to the destination, and is lost with it.
    blocksDeleteOf: [CloudWatchLogsDeliveryDestination.type],
  });

const cloudWatchLogsDeliveryDestinationPolicySchema =
  cloudWatchLogsDeliveryDestinationPolicy.defineSchema({
    DeliveryDestinationName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(/^[\w-]{1,60}$/, "Expected 1 to 60 letters, digits and _ -"),
      ),
    },
    /** The whole policy of the destination. */
    DeliveryDestinationPolicy: {
      propertyType: "param",
      presence: "required",
      value: policyDocument(51_200),
    },
  } as const);

/**
 * Untested. Replacement is disabled. The policy of a delivery destination,
 * which lets other accounts deliver logs to it. Create fails when the
 * destination has a policy. Delete succeeds when the policy or the destination
 * is already gone.
 *
 * Follows the blueprint `aws/cloudwatch-logs/delivery-destination-policy` at
 * version 1.0.0.
 */
export const CloudWatchLogsDeliveryDestinationPolicy =
  cloudWatchLogsDeliveryDestinationPolicySchema.defineOperations({
    // CloudWatch Logs has no conditional write for a policy. A policy that
    // someone writes between the read and the put is lost.
    create: async (params) => {
      const name = params.DeliveryDestinationName;
      if (await orMissing(getPolicy(name))) {
        throw new Error(
          `The delivery destination ${name} already has a policy, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, copy the statements that you need into your code, delete the policy in CloudWatch Logs and deploy again.`,
        );
      }
      try {
        await putPolicy(params);
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    read: async ({ DeliveryDestinationName }, _context, params) => ({
      DeliveryDestinationName,
      DeliveryDestinationPolicy: observedPolicy(
        await getPolicy(DeliveryDestinationName),
        params?.DeliveryDestinationPolicy,
      ),
    }),

    update: async (key, _patch, params) => {
      await change(() => putPolicy({ ...params, ...key }));
    },

    delete: ({ DeliveryDestinationName }) =>
      remove(() =>
        cloudWatchLogsClient().deleteDeliveryDestinationPolicy({
          deliveryDestinationName: DeliveryDestinationName,
        }),
      ),
  });

export type CloudWatchLogsDeliveryDestinationPolicyInstance = InstanceType<
  typeof CloudWatchLogsDeliveryDestinationPolicy
>;

/** Throws the error for a missing resource without a policy. */
async function getPolicy(
  deliveryDestinationName: string,
): Promise<PolicyDocument> {
  const name = "CloudWatchLogsDeliveryDestinationPolicy";
  const { policy } = await readOrMissing(name, () =>
    cloudWatchLogsClient().getDeliveryDestinationPolicy({
      deliveryDestinationName,
    }),
  );
  const text = policy?.deliveryDestinationPolicy;
  // The blueprint doesn't say how AWS answers for a destination without a
  // policy, so an answer without one counts as none.
  if (!text) throw new ResourceNotFoundError(`${name} was not found`);
  return parsePolicy(text) ?? { Version: "2012-10-17", Statement: [] };
}

const putPolicy = (
  params: CloudWatchLogsDeliveryDestinationPolicySchema["CreateParams"],
) =>
  cloudWatchLogsClient().putDeliveryDestinationPolicy({
    deliveryDestinationName: params.DeliveryDestinationName,
    deliveryDestinationPolicy: JSON.stringify(params.DeliveryDestinationPolicy),
  });
