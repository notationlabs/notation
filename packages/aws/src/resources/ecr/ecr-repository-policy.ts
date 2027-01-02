// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { samePolicy } from "src/resources/s3-policy-document";
import type {
  ConditionValue,
  PolicyPrincipal,
} from "src/resources/templates/iam.policy";
import { ecrClient } from "./client";
import { ECRRepository } from "./ecr-repository";

/** A statement without a resource, because it applies to the repository. */
export type ECRRepositoryPolicyStatement = {
  Sid?: string;
  Effect: "Allow" | "Deny";
  Principal?: PolicyPrincipal;
  NotPrincipal?: PolicyPrincipal;
  Action?: string | string[];
  NotAction?: string | string[];
  Condition?: Record<string, Record<string, ConditionValue | ConditionValue[]>>;
};

export type ECRRepositoryPolicyDocument = {
  Version: "2012-10-17" | "2008-10-17";
  Id?: string;
  Statement: ECRRepositoryPolicyStatement[];
};

export type ECRRepositoryPolicySchema = {
  Key: { RepositoryName: string };
  CreateParams: { RepositoryName: string; Policy: ECRRepositoryPolicyDocument };
  UpdateParams: { Policy: ECRRepositoryPolicyDocument };
  ReadResult: { RepositoryName: string; Policy: ECRRepositoryPolicyDocument };
};

const ecrRepositoryPolicy = resource<ECRRepositoryPolicySchema>({
  type: "aws/ecr/ECRRepositoryPolicy",
  provider: "@notation/aws/resources/ecr",
  deletes: false,
  // SetRepositoryPolicy replaces a policy that exists, whoever wrote it.
  requireCreateResult: true,
  // Only another repository replaces the resource, so both policies can exist.
  replaceCreatesFirst: true,
  // The policy belongs to the repository, and is lost with it.
  blocksDeleteOf: [ECRRepository.type],
});

const oneOrMore = v.union([
  v.string(),
  v.pipe(v.array(v.string()), v.minLength(1)),
]);

const principal = v.union([v.literal("*"), v.record(v.string(), oneOrMore)]);

const conditionValue = v.union([v.string(), v.number(), v.boolean()]);

const statement = v.pipe(
  v.strictObject({
    Sid: v.optional(v.string()),
    Effect: v.picklist(["Allow", "Deny"]),
    Principal: v.optional(principal),
    NotPrincipal: v.optional(principal),
    Action: v.optional(oneOrMore),
    NotAction: v.optional(oneOrMore),
    Condition: v.optional(
      v.record(
        v.string(),
        v.record(
          v.string(),
          v.union([conditionValue, v.array(conditionValue)]),
        ),
      ),
    ),
  }),
  v.check(
    (entry) =>
      (["Principal", "Action"] as const).every(
        (name) =>
          (entry[name] === undefined) !== (entry[`Not${name}`] === undefined),
      ),
    "Expected a Principal or NotPrincipal, and an Action or NotAction",
  ),
);

const ecrRepositoryPolicySchema = ecrRepositoryPolicy.defineSchema({
  RepositoryName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.string(),
  },
  /** The whole policy of the repository. */
  Policy: {
    propertyType: "param",
    presence: "required",
    value: v.strictObject({
      Version: v.picklist(["2012-10-17", "2008-10-17"]),
      Id: v.optional(v.string()),
      Statement: v.pipe(v.array(statement), v.minLength(1)),
    }),
  },
} as const);

/**
 * The policy of an ECR repository, which says who can push and pull its
 * images. ECR keeps one for each repository. Create fails when the repository
 * has a policy. Delete succeeds when the policy or the repository is already
 * gone.
 *
 * Follows the blueprint `aws/ecr/repository-policy` at version 1.0.0.
 */
export const ECRRepositoryPolicy = ecrRepositoryPolicySchema.defineOperations({
  // ECR has no conditional write for a policy. A policy that someone writes
  // between the read and the set is lost.
  create: async (params) => {
    if (await getPolicy(params.RepositoryName)) {
      throw new Error(
        `The ECR repository ${params.RepositoryName} already has a policy, and Notation can't confirm that this deployment created it. ECR keeps one for each repository. If you changed the ID of the resource in your code, change it back. Otherwise, copy the statements that you need into your code, delete the policy in ECR and deploy again.`,
      );
    }
    try {
      await setPolicy(params.RepositoryName, params.Policy);
    } catch (error) {
      throw mapToStandardCreateError(error);
    }
  },

  // AWS can return a document in another form. The document of config is
  // returned if ECR has the same policy.
  read: async (key, _context, params) => {
    const live = await getPolicy(key.RepositoryName);
    if (!live) {
      throw new ResourceNotFoundError("ECR repository policy was not found");
    }
    const sent = params?.Policy;
    return {
      RepositoryName: key.RepositoryName,
      Policy: sent && samePolicy(live, sent) ? sent : live,
    };
  },

  update: async (key, _patch, params) => {
    try {
      await setPolicy(key.RepositoryName, params.Policy);
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: async (key) => {
    const ecr = ecrClient();
    try {
      await ecr.deleteRepositoryPolicy({ repositoryName: key.RepositoryName });
    } catch (error) {
      const known = matchError(error, ecr.deleteRepositoryPolicy);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },
});

export type ECRRepositoryPolicyInstance = InstanceType<
  typeof ECRRepositoryPolicy
>;

/** Returns undefined when there is no policy, or no repository. */
async function getPolicy(
  repositoryName: string,
): Promise<ECRRepositoryPolicyDocument | undefined> {
  const ecr = ecrClient();
  try {
    const { policyText } = await ecr.getRepositoryPolicy({ repositoryName });
    // Only a missing-policy error proves that the repository has none.
    if (!policyText) {
      throw new Error(`ECR returned no policy for ${repositoryName}`);
    }
    const document = JSON.parse(policyText);
    return { ...document, Statement: [document.Statement].flat() };
  } catch (error) {
    const known = matchError(error, ecr.getRepositoryPolicy);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

// Leaves out `force`, so ECR refuses a policy that would lock out the identity
// that deploys.
const setPolicy = (
  repositoryName: string,
  policy: ECRRepositoryPolicyDocument,
) =>
  ecrClient().setRepositoryPolicy({
    repositoryName,
    policyText: JSON.stringify(policy),
  });
