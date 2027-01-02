// Checking level: standard
import { isDeepStrictEqual } from "node:util";
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { ecrClient } from "./client";
import { ECRRepository } from "./ecr-repository";

export type ECRLifecyclePolicyRule = {
  rulePriority: number;
  description?: string;
  /** Which images the rule applies to. */
  selection: Record<string, string | number | string[]>;
  /** What ECR does with them, such as `{ type: "expire" }`. */
  action: Record<string, string>;
};

export type ECRLifecyclePolicyDocument = { rules: ECRLifecyclePolicyRule[] };

export type ECRLifecyclePolicySchema = {
  Key: { RepositoryName: string };
  CreateParams: { RepositoryName: string; Policy: ECRLifecyclePolicyDocument };
  UpdateParams: { Policy: ECRLifecyclePolicyDocument };
  ReadResult: { RepositoryName: string; Policy: ECRLifecyclePolicyDocument };
};

const ecrLifecyclePolicy = resource<ECRLifecyclePolicySchema>({
  type: "aws/ecr/ECRLifecyclePolicy",
  provider: "@notation/aws/resources/ecr",
  deletes: false,
  // PutLifecyclePolicy replaces a policy that exists, whoever wrote it.
  requireCreateResult: true,
  // Only another repository replaces the resource, so both policies can exist.
  replaceCreatesFirst: true,
  // The policy belongs to the repository, and is lost with it.
  blocksDeleteOf: [ECRRepository.type],
});

const ecrLifecyclePolicySchema = ecrLifecyclePolicy.defineSchema({
  RepositoryName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.string(),
  },
  /** The whole lifecycle policy of the repository. */
  Policy: {
    propertyType: "param",
    presence: "required",
    value: v.strictObject({
      rules: v.pipe(
        v.array(
          v.strictObject({
            rulePriority: v.pipe(v.number(), v.integer()),
            description: v.optional(v.string()),
            selection: v.record(
              v.string(),
              v.union([v.string(), v.number(), v.array(v.string())]),
            ),
            action: v.record(v.string(), v.string()),
          }),
        ),
        v.minLength(1),
        v.maxLength(50, "Expected at most 50 rules"),
      ),
    }),
  },
} as const);

/**
 * The lifecycle policy of an ECR repository, by which ECR archives and deletes
 * images. ECR keeps one for each repository. Create fails when the repository
 * has a lifecycle policy. Delete succeeds when the policy or the repository is
 * already gone.
 *
 * Follows the blueprint `aws/ecr/lifecycle-policy` at version 1.0.0.
 */
export const ECRLifecyclePolicy = ecrLifecyclePolicySchema.defineOperations({
  // ECR has no conditional write for a policy. A policy that someone writes
  // between the read and the put is lost.
  create: async (params) => {
    if (await getPolicy(params.RepositoryName)) {
      throw new Error(
        `The ECR repository ${params.RepositoryName} already has a lifecycle policy, and Notation can't confirm that this deployment created it. ECR keeps one for each repository. If you changed the ID of the resource in your code, change it back. Otherwise, copy the rules that you need into your code, delete the lifecycle policy in ECR and deploy again.`,
      );
    }
    try {
      await putPolicy(params.RepositoryName, params.Policy);
    } catch (error) {
      throw mapToStandardCreateError(error);
    }
  },

  // The document of config is returned if ECR has the same rules, so that
  // their order in the list doesn't count as a change.
  read: async (key, _context, params) => {
    const live = await getPolicy(key.RepositoryName);
    if (!live) {
      throw new ResourceNotFoundError("ECR lifecycle policy was not found");
    }
    const sent = params?.Policy;
    const same = sent && isDeepStrictEqual(byPriority(live), byPriority(sent));
    return { RepositoryName: key.RepositoryName, Policy: same ? sent : live };
  },

  update: async (key, _patch, params) => {
    try {
      await putPolicy(key.RepositoryName, params.Policy);
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: async (key) => {
    const ecr = ecrClient();
    try {
      await ecr.deleteLifecyclePolicy({ repositoryName: key.RepositoryName });
    } catch (error) {
      const known = matchError(error, ecr.deleteLifecyclePolicy);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },
});

export type ECRLifecyclePolicyInstance = InstanceType<
  typeof ECRLifecyclePolicy
>;

/** ECR applies the rules by priority, whatever their order in the list is. */
const byPriority = ({ rules }: ECRLifecyclePolicyDocument) =>
  [...rules].sort((a, b) => a.rulePriority - b.rulePriority);

/** Returns undefined when there is no policy, or no repository. */
async function getPolicy(
  repositoryName: string,
): Promise<ECRLifecyclePolicyDocument | undefined> {
  const ecr = ecrClient();
  try {
    const { lifecyclePolicyText } = await ecr.getLifecyclePolicy({
      repositoryName,
    });
    // Only a missing-policy error proves that the repository has none.
    if (!lifecyclePolicyText) {
      throw new Error(`ECR returned no lifecycle policy for ${repositoryName}`);
    }
    return JSON.parse(lifecyclePolicyText);
  } catch (error) {
    const known = matchError(error, ecr.getLifecyclePolicy);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

const putPolicy = (
  repositoryName: string,
  policy: ECRLifecyclePolicyDocument,
) =>
  ecrClient().putLifecyclePolicy({
    repositoryName,
    lifecyclePolicyText: JSON.stringify(policy),
  });
