// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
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
import { bedrockClient } from "./client";
import { readOrMissing } from "./shared";

export type BedrockResourcePolicyKey = { ResourceArn: string };

export type BedrockResourcePolicyUpdateParams = {
  ResourcePolicy: PolicyDocument;
};

export type BedrockResourcePolicyCreateParams = BedrockResourcePolicyKey &
  BedrockResourcePolicyUpdateParams;

export type BedrockResourcePolicySchema = {
  Key: BedrockResourcePolicyKey;
  CreateParams: BedrockResourcePolicyCreateParams;
  UpdateParams: BedrockResourcePolicyUpdateParams;
  ReadResult: {};
};

const bedrockResourcePolicy = resource<BedrockResourcePolicySchema>({
  type: "aws/bedrock/BedrockResourcePolicy",
  provider: "@notation/aws/resources/bedrock",
  deletes: false,
  untested: true,
  // PutResourcePolicy replaces a policy that exists, whoever wrote it.
  requireCreateResult: true,
  // The blueprint doesn't say how soon a read finds a new policy.
  readLagsCreate: true,
});

const bedrockResourcePolicySchema = bedrockResourcePolicy.defineSchema({
  /**
   * The ARN of a custom model, a guardrail, a guardrail profile or a knowledge
   * base.
   */
  ResourceArn: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.maxLength(255),
      v.regex(
        /^arn:aws[^:]*:bedrock:[a-z0-9-]+:\d{12}:(custom-model|guardrail|guardrail-profile|knowledge-base)\/[^\s*]+$/,
        "Expected the ARN of a custom model, guardrail, guardrail profile or knowledge base",
      ),
    ),
  },
  /** The whole policy. */
  ResourcePolicy: {
    propertyType: "param",
    presence: "required",
    value: policyDocument(20_480),
  },
} as const);

/**
 * Untested. Replacement is disabled. The policy of a custom model, guardrail,
 * guardrail profile or knowledge base, which lets other AWS accounts use it.
 * Bedrock keeps one for each. Create fails when there is a policy.
 *
 * Follows the blueprint `aws/bedrock/resource-policy` at version 1.0.0.
 */
export const BedrockResourcePolicy =
  bedrockResourcePolicySchema.defineOperations({
    // Bedrock has no conditional write for a policy. A policy that someone
    // writes between the read and the put is lost.
    create: async (params) => {
      if (await getPolicy(params.ResourceArn)) {
        throw new Error(
          `${params.ResourceArn} already has a policy, and Notation can't confirm that this deployment created it. Bedrock keeps one for each resource. If you changed the ID of the resource in your code, change it back. Otherwise, copy the statements that you need into your code, delete the policy in Bedrock and deploy again.`,
        );
      }
      await putPolicy(params, mapToStandardCreateError);
    },

    read: async ({ ResourceArn }, _context, params) => {
      const live = await getPolicy(ResourceArn);
      if (!live) {
        throw new ResourceNotFoundError("BedrockResourcePolicy was not found");
      }
      return {
        ResourceArn,
        ResourcePolicy: observedPolicy(live, params?.ResourcePolicy),
      };
    },

    update: async (key, _patch, params) => {
      await putPolicy({ ...params, ...key }, mapToStandardError);
    },

    delete: async ({ ResourceArn }) => {
      const bedrock = bedrockClient();
      try {
        await bedrock.deleteResourcePolicy({ resourceArn: ResourceArn });
      } catch (error) {
        const known = matchError(error, bedrock.deleteResourcePolicy);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  });

export type BedrockResourcePolicyInstance = InstanceType<
  typeof BedrockResourcePolicy
>;

/**
 * Returns undefined when there is no policy, or nothing with the ARN. The
 * blueprint doesn't say whether Bedrock answers with an error or with an empty
 * document when there is no policy, so both count.
 */
async function getPolicy(
  resourceArn: string,
): Promise<PolicyDocument | undefined> {
  const output = await readOrMissing(() =>
    bedrockClient().getResourcePolicy({ resourceArn }),
  );
  return parsePolicy(output?.resourcePolicy);
}

async function putPolicy(
  { ResourceArn, ResourcePolicy }: BedrockResourcePolicyCreateParams,
  map: typeof mapToStandardError,
): Promise<void> {
  const bedrock = bedrockClient();
  try {
    await bedrock.putResourcePolicy({
      resourceArn: ResourceArn,
      resourcePolicy: JSON.stringify(ResourcePolicy),
    });
  } catch (error) {
    throw map(error, { known: matchError(error, bedrock.putResourcePolicy) });
  }
}
