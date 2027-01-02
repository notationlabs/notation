// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import { dynamoDbClient } from "src/resources/utils/aws-clients";
import { change, orMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import {
  observedPolicy,
  parsePolicy,
  policyDocument,
  type PolicyDocument,
} from "src/resources/utils/policy-document";
import { Table } from "./table";

export type DynamoDBResourcePolicyKey = { ResourceArn: string };

export type DynamoDBResourcePolicyUpdateParams = { Policy: PolicyDocument };

export type DynamoDBResourcePolicySchema = {
  Key: DynamoDBResourcePolicyKey;
  CreateParams: DynamoDBResourcePolicyKey & DynamoDBResourcePolicyUpdateParams;
  UpdateParams: DynamoDBResourcePolicyUpdateParams;
  ReadResult: {};
};

const dynamoDBResourcePolicy = resource<DynamoDBResourcePolicySchema>({
  type: "aws/dynamodb/DynamoDBResourcePolicy",
  provider: "@notation/aws/resources",
  deletes: false,
  untested: true,
  requireCreateResult: true,
  // A read can return the state from before a change for a few seconds.
  readLagsCreate: true,
  readLag: 5,
  // The policy belongs to the table, and is lost with it.
  blocksDeleteOf: [Table.type],
});

const dynamoDBResourcePolicySchema = dynamoDBResourcePolicy.defineSchema({
  /** The ARN of a table or of a stream, not of an index. */
  ResourceArn: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.maxLength(1_283),
      v.regex(
        /^arn:[^:]+:dynamodb:[^:]+:\d{12}:table\/[a-zA-Z0-9_.-]+(\/stream\/[^/]+)?$/,
        "Expected the ARN of a table or of a stream",
      ),
    ),
  },
  /** The whole policy. That of a table also covers its indexes. */
  Policy: {
    propertyType: "param",
    presence: "required",
    value: policyDocument(20_480),
  },
} as const);

/**
 * Untested. Replacement is disabled. The policy of a DynamoDB table or stream,
 * which says who else can use it. DynamoDB keeps one for each. Create fails
 * when there is one already, and deploy never overwrites or takes it over.
 *
 * Follows the blueprint `aws/dynamodb/resource-policy` at version 1.1.0.
 */
export const DynamoDBResourcePolicy =
  dynamoDBResourcePolicySchema.defineOperations({
    create: async (params) => {
      if (await orMissing(getPolicy(params.ResourceArn))) {
        throw new Error(takenMessage(params.ResourceArn));
      }
      const dynamodb = dynamoDbClient();
      try {
        await dynamodb.putResourcePolicy({
          ...putRequest(params),
          // DynamoDB then refuses the put if there is a policy.
          ExpectedRevisionId: "NO_POLICY",
        });
      } catch (error) {
        const known = matchError(error, dynamodb.putResourcePolicy);
        // There was no policy a moment ago. The SDK sends the request again
        // when an answer is lost, so this deploy may have written it.
        if (known?.code === "PolicyNotFoundException") {
          throw new ResourceCreationUnknownError(
            takenMessage(params.ResourceArn),
            { cause: error },
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async ({ ResourceArn }, _context, params) => ({
      ResourceArn,
      Policy: observedPolicy(await getPolicy(ResourceArn), params?.Policy),
    }),

    // For 15 seconds after a change, DynamoDB refuses another one with an
    // error that makes deploy try again.
    update: async (key, _patch, params) => {
      await change(() =>
        dynamoDbClient().putResourcePolicy(putRequest({ ...params, ...key })),
      );
    },

    // DynamoDB also succeeds without a policy.
    delete: async ({ ResourceArn }) => {
      try {
        await dynamoDbClient().deleteResourcePolicy({ ResourceArn });
      } catch (error) {
        if (isMissing(error)) return;
        throw mapToStandardError(error);
      }
    },
  });

export type DynamoDBResourcePolicyInstance = InstanceType<
  typeof DynamoDBResourcePolicy
>;

const takenMessage = (arn: string) =>
  `${arn} already has a policy, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, copy the statements that you need into your code, delete the policy in DynamoDB and deploy again.`;

/**
 * Whether there is no policy, table or stream. The blueprint knows only the
 * message for a table, and AWS uses these codes for nothing else here.
 */
const isMissing = (error: unknown) =>
  ["PolicyNotFoundException", "ResourceNotFoundException"].includes(
    errorMetadata(error)?.code ?? "",
  );

/** Throws the error for a missing resource without a policy or a table. */
async function getPolicy(ResourceArn: string): Promise<PolicyDocument> {
  let text: string | undefined;
  try {
    ({ Policy: text } = await dynamoDbClient().getResourcePolicy({
      ResourceArn,
    }));
  } catch (error) {
    if (!isMissing(error)) throw mapToStandardError(error);
    throw new ResourceNotFoundError("DynamoDBResourcePolicy was not found", {
      cause: error,
    });
  }
  // Only an error proves that there is no policy.
  if (!text) throw new Error(`DynamoDB returned no policy for ${ResourceArn}`);
  return parsePolicy(text) ?? { Version: "2012-10-17", Statement: [] };
}

// Leaves out ConfirmRemoveSelfResourceAccess, so that DynamoDB can refuse a
// policy that would lock out the identity that deploys.
const putRequest = (params: DynamoDBResourcePolicySchema["CreateParams"]) => ({
  ResourceArn: params.ResourceArn,
  Policy: JSON.stringify(params.Policy),
});
