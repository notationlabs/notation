// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import { findEntry } from "src/resources/utils/find-entry";
import { optionalPackage } from "src/resources/utils/optional-package";
import { openSearchServerlessClient } from "./client";
import {
  policyDescription,
  policyDocument,
  policyName,
  policyOperations,
  type PolicySchema,
} from "./shared";

const values = (
  await optionalPackage(
    "opensearchserverless",
    () =>
      import("@notation/blueprints-aws-opensearchserverless/lifecycle-policy"),
  )
).values;

type Type = (typeof values)["type"][number];

export type OpenSearchServerlessLifecyclePolicySchema = PolicySchema<Type>;

const openSearchServerlessLifecyclePolicy =
  resource<OpenSearchServerlessLifecyclePolicySchema>({
    type: "aws/opensearchserverless/OpenSearchServerlessLifecyclePolicy",
    provider: "@notation/aws/resources/opensearchserverless",
    deletes: false,
    requireCreateResult: true,
    untested: true,
  });

const openSearchServerlessLifecyclePolicySchema =
  openSearchServerlessLifecyclePolicy.defineSchema({
    Type: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.picklist(values.type),
    },
    PolicyName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: policyName,
    },
    /** It can't be removed once it is set. */
    Description: {
      propertyType: "param",
      presence: "optional",
      value: policyDescription,
    },
    /** The whole document, which is an object with a list of rules. */
    Policy: {
      propertyType: "param",
      presence: "required",
      value: policyDocument,
    },
  } as const);

/**
 * Untested. Replacement is disabled. Says how long matching
 * indexes keep their documents.
 * Create fails when a policy has the type and name, and deploy doesn't take it
 * over.
 *
 * Follows the blueprint `aws/opensearchserverless/lifecycle-policy` at version 1.0.0.
 */
export const OpenSearchServerlessLifecyclePolicy =
  openSearchServerlessLifecyclePolicySchema.defineOperations(
    policyOperations<Type>({
      label: "lifecycle policy",
      get: async ({ type, name }) => {
        const { lifecyclePolicyDetails, lifecyclePolicyErrorDetails } =
          await openSearchServerlessClient().batchGetLifecyclePolicy({
            identifiers: [{ type, name }],
          });
        const live = lifecyclePolicyDetails?.find(
          (policy) => policy.type === type && policy.name === name,
        );
        if (live) return live;
        // AWS doesn't document the error code of a policy that doesn't exist, so
        // the list decides.
        const listed = await findEntry(
          async (nextToken) => {
            const page =
              await openSearchServerlessClient().listLifecyclePolicies({
                type,
                nextToken,
              });
            return {
              entries: page.lifecyclePolicySummaries,
              next: page.nextToken,
            };
          },
          (policy) => [policy.type, policy.name],
          [type, name],
        );
        if (!listed) return undefined;
        const failure = lifecyclePolicyErrorDetails?.[0];
        throw new Error(
          `AWS lists the lifecycle policy ${name}, but couldn't read it: ${failure?.errorCode} ${failure?.errorMessage}`,
        );
      },
      create: (input) =>
        openSearchServerlessClient().createLifecyclePolicy(input),
      update: (input) =>
        openSearchServerlessClient().updateLifecyclePolicy(input),
      delete: (key) => openSearchServerlessClient().deleteLifecyclePolicy(key),
    }),
  );

export type OpenSearchServerlessLifecyclePolicyInstance = InstanceType<
  typeof OpenSearchServerlessLifecyclePolicy
>;
