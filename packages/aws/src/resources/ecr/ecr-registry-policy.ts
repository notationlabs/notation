// Checking level: untested
import { resource } from "@notation/resource";
import * as v from "valibot";
import {
  samePolicy,
  type BucketPolicyDocument,
} from "src/resources/s3-policy-document";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { oneAtATime } from "src/resources/utils/one-at-a-time";
import { resourcePolicy } from "src/resources/utils/resource-policy";
import { ecrClient } from "./client";
import { registryIdOf, registrySettingTaken } from "./registry";

/** A policy of the registry. Its statements name the repositories. */
export type ECRRegistryPolicyDocument = BucketPolicyDocument;

export type ECRRegistryPolicySchema = {
  Key: { RegistryId: string };
  CreateParams: { Policy: ECRRegistryPolicyDocument };
  UpdateParams: { Policy: ECRRegistryPolicyDocument };
  ReadResult: {};
};

const NAME = "ECRRegistryPolicy";

const ecrRegistryPolicy = resource<ECRRegistryPolicySchema>({
  type: "aws/ecr/ECRRegistryPolicy",
  provider: "@notation/aws/resources/ecr",
  deletes: false,
  untested: true,
});

const createInTurn = oneAtATime();

/**
 * Untested. Replacement is disabled. The policy of the private ECR registry of
 * an account in a Region, which says who can replicate images into it and use
 * its pull through cache. A registry has one policy. Create fails if it has one
 * already. If someone else writes a policy between the read and the create,
 * deploy overwrites it.
 *
 * Follows the blueprint `aws/ecr/registry-policy` at version 1.0.0.
 */
export const ECRRegistryPolicy = ecrRegistryPolicy
  .defineSchema({
    /** The ID of the registry, which is the ID of the account. */
    RegistryId: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /**
     * The whole policy of the registry.
     *
     * Constraint: at most 10240 characters as JSON
     */
    Policy: {
      propertyType: "param",
      presence: "required",
      value: resourcePolicy(10_240),
    },
  } as const)
  .defineOperations({
    create: (params) =>
      createInTurn(async () => {
        if (await orMissing(readPolicy())) {
          throw registrySettingTaken("a policy", "delete the policy in ECR");
        }
        try {
          return { RegistryId: registryIdOf(await putPolicy(params.Policy)) };
        } catch (error) {
          throw mapToStandardCreateError(error);
        }
      }),

    // AWS can return a document in another form. The document of config is
    // returned if ECR has the same policy.
    read: async (key, _context, params) => {
      const live = await readPolicy();
      const sent = params?.Policy;
      return { ...key, Policy: sent && samePolicy(live, sent) ? sent : live };
    },

    update: async (_key, _patch, params) => {
      await change(() => putPolicy(params.Policy));
    },

    delete: () => remove(() => ecrClient().deleteRegistryPolicy({})),
  });

export type ECRRegistryPolicyInstance = InstanceType<typeof ECRRegistryPolicy>;

async function readPolicy(): Promise<ECRRegistryPolicyDocument> {
  const { policyText } = await readOrMissing(NAME, () =>
    ecrClient().getRegistryPolicy({}),
  );
  // Only the error for a missing policy proves that the registry has none.
  if (!policyText) throw new Error("ECR returned no text for its policy");
  const document = JSON.parse(policyText);
  return { ...document, Statement: [document.Statement].flat() };
}

const putPolicy = (policy: ECRRegistryPolicyDocument) =>
  ecrClient().putRegistryPolicy({ policyText: JSON.stringify(policy) });
