// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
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
      import("@notation/blueprints-aws-opensearchserverless/security-policy"),
  )
).values;

type Type = (typeof values)["type"][number];

export type OpenSearchServerlessSecurityPolicySchema = PolicySchema<Type>;

const openSearchServerlessSecurityPolicy =
  resource<OpenSearchServerlessSecurityPolicySchema>({
    type: "aws/opensearchserverless/OpenSearchServerlessSecurityPolicy",
    provider: "@notation/aws/resources/opensearchserverless",
    deletes: false,
    requireCreateResult: true,
    untested: true,
  });

const openSearchServerlessSecurityPolicySchema =
  openSearchServerlessSecurityPolicy.defineSchema({
    /** `"network"` or `"encryption"`. */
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
    /** The whole document, in the form of its type. */
    Policy: {
      propertyType: "param",
      presence: "required",
      value: policyDocument,
    },
  } as const);

/**
 * Untested. Replacement is disabled. Says from which
 * networks clients reach matching collections, or which key encrypts new ones.
 * Create fails when a policy has the type and name, and deploy doesn't take it
 * over.
 *
 * Follows the blueprint `aws/opensearchserverless/security-policy` at version 1.0.0.
 */
export const OpenSearchServerlessSecurityPolicy =
  openSearchServerlessSecurityPolicySchema.defineOperations(
    policyOperations<Type>({
      label: "security policy",
      get: async (key) =>
        (await openSearchServerlessClient().getSecurityPolicy(key))
          .securityPolicyDetail,
      create: (input) =>
        openSearchServerlessClient().createSecurityPolicy(input),
      update: (input) =>
        openSearchServerlessClient().updateSecurityPolicy(input),
      delete: (key) => openSearchServerlessClient().deleteSecurityPolicy(key),
    }),
  );

export type OpenSearchServerlessSecurityPolicyInstance = InstanceType<
  typeof OpenSearchServerlessSecurityPolicy
>;
