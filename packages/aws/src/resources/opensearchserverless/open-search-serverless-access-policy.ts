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

export type { OpenSearchServerlessPolicyDocument } from "./shared";

const values = (
  await optionalPackage(
    "opensearchserverless",
    () => import("@notation/blueprints-aws-opensearchserverless/access-policy"),
  )
).values;

type Type = (typeof values)["type"][number];

export type OpenSearchServerlessAccessPolicySchema = PolicySchema<Type>;

const openSearchServerlessAccessPolicy =
  resource<OpenSearchServerlessAccessPolicySchema>({
    type: "aws/opensearchserverless/OpenSearchServerlessAccessPolicy",
    provider: "@notation/aws/resources/opensearchserverless",
    deletes: false,
    requireCreateResult: true,
    untested: true,
  });

const openSearchServerlessAccessPolicySchema =
  openSearchServerlessAccessPolicy.defineSchema({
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
    /** A list of rule sets, each with the principals that it grants access to. */
    Policy: {
      propertyType: "param",
      presence: "required",
      value: policyDocument,
    },
  } as const);

/**
 * Untested. Replacement is disabled. Grants IAM and SAML
 * identities access to the data of matching collections and indexes.
 * Create fails when a policy has the type and name, and deploy doesn't take it
 * over.
 *
 * Follows the blueprint `aws/opensearchserverless/access-policy` at version 1.0.0.
 */
export const OpenSearchServerlessAccessPolicy =
  openSearchServerlessAccessPolicySchema.defineOperations(
    policyOperations<Type>({
      label: "data access policy",
      get: async (key) =>
        (await openSearchServerlessClient().getAccessPolicy(key))
          .accessPolicyDetail,
      create: (input) => openSearchServerlessClient().createAccessPolicy(input),
      update: (input) => openSearchServerlessClient().updateAccessPolicy(input),
      delete: (key) => openSearchServerlessClient().deleteAccessPolicy(key),
    }),
  );

export type OpenSearchServerlessAccessPolicyInstance = InstanceType<
  typeof OpenSearchServerlessAccessPolicy
>;
