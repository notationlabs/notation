import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  DeleteRolePolicyInput,
  GetRolePolicyOutput,
  PutRolePolicyInput,
} from "@notation/blueprints-aws-iam";
import { iamClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { AwsSchema } from "src/resources/utils/types";
import type {
  PolicyDocument,
  PolicyStatement,
  ResolvedPolicyStatement,
} from "src/resources/templates/iam.policy";
import type { LambdaIamRoleInstance } from "./lambda-role";

export type { PolicyDocument, PolicyStatement, ResolvedPolicyStatement };

/**
 * An inline policy of a Lambda's role. The params hold the policy document
 * as a structured map, so diff and plan compare each statement. The provider
 * encodes it as JSON only in API calls.
 */
type LambdaRolePolicyParams = Omit<PutRolePolicyInput, "PolicyDocument"> & {
  PolicyDocument: PolicyDocument;
};

export type LambdaRolePolicyDependencies = {
  role: LambdaIamRoleInstance;
};

export type LambdaRolePolicySchema = AwsSchema<{
  Key: DeleteRolePolicyInput;
  CreateParams: LambdaRolePolicyParams;
  ReadResult: LambdaRolePolicyParams;
}>;

const stringOrStrings = v.union([v.string(), v.array(v.string())]);

const principalValue = v.union([
  v.literal("*"),
  v.record(v.string(), stringOrStrings),
]);

const conditionValue = v.union([v.string(), v.number(), v.boolean()]);

const hasAcceptedCharacters = (value: unknown) =>
  !/[^\u0000-\u00FF]/.test(JSON.stringify(value));
const charactersMessage = "Expected only characters up to U+00FF";

// Accepts the IAM policy grammar, except what IAM refuses in a role's inline
// policy, since a read returns whatever document IAM holds, including one
// edited outside Notation.
const policyStatementGrammar = v.intersect([
  v.object({
    Sid: v.optional(
      v.pipe(
        v.string(),
        v.regex(/^[0-9A-Za-z]*$/, "Expected only letters and digits"),
      ),
    ),
    Effect: v.picklist(["Allow", "Deny"]),
    // A check rather than `v.never()`, which would change the param's type.
    Principal: v.optional(
      v.pipe(
        principalValue,
        v.check(() => false, "A role's inline policy can't have a Principal"),
      ),
    ),
    NotPrincipal: v.optional(principalValue),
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
  v.union([
    v.object({ Action: stringOrStrings, NotAction: v.optional(v.never()) }),
    v.object({ NotAction: stringOrStrings, Action: v.optional(v.never()) }),
  ]),
  v.union([
    v.object({ Resource: stringOrStrings, NotResource: v.optional(v.never()) }),
    v.object({ NotResource: stringOrStrings, Resource: v.optional(v.never()) }),
  ]),
]);

// Checks the characters of each statement, not of the whole document, so that
// an output that isn't known at plan hides only the issues of its statement.
const policyStatementValue = v.pipe(
  policyStatementGrammar,
  v.check((statement) => hasAcceptedCharacters(statement), charactersMessage),
);

/**
 * The limit on the total size of a role's inline policies. IAM doesn't count
 * white space.
 */
const MAX_POLICY_LENGTH = 10_240;

const policyDocumentValue = v.pipe(
  v.object({
    Version: v.optional(v.picklist(["2012-10-17", "2008-10-17"])),
    Id: v.optional(
      v.pipe(
        v.string(),
        v.check((id) => hasAcceptedCharacters(id), charactersMessage),
      ),
    ),
    Statement: v.array(policyStatementValue),
  }),
  v.check(
    (document) =>
      JSON.stringify(document).replace(/\s/g, "").length <= MAX_POLICY_LENGTH,
    `Expected a document of at most ${MAX_POLICY_LENGTH} characters, white space aside`,
  ),
);

const lambdaRolePolicy = resource<LambdaRolePolicySchema>({
  type: "aws/lambda/LambdaRolePolicy",
  provider: "@notation/aws/resources",
  deletes: false,
});

const lambdaRolePolicySchema = lambdaRolePolicy.defineSchema({
  RoleName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
    primaryKey: true,
  },
  PolicyName: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[A-Za-z0-9_+=,.@-]{1,128}$/,
        "Expected 1 to 128 letters, digits and _ + = , . @ -",
      ),
    ),
    secondaryKey: true,
  },
  PolicyDocument: {
    propertyType: "param",
    presence: "required",
    value: policyDocumentValue,
    // Statements are concatenated in the order the engine sorts them into,
    // so the document does not depend on the order code ran in. Each
    // statement is whole, so a contribution gives its required fields.
    collect: (items: Partial<PolicyDocument>[]) => ({
      Version: "2012-10-17",
      Statement: items.flatMap((item) => item.Statement ?? []),
    }),
  },
} as const);

/**
 * The inline policy of a Lambda function's execution role. Delete succeeds
 * when the policy or its role is already gone.
 *
 * Follows the blueprint `aws/iam/role-policy` at version 2.2.1.
 */
export const LambdaRolePolicy = lambdaRolePolicySchema
  .defineOperations({
    create: async (params) => {
      const input = putRolePolicyInput(params);
      try {
        await iamClient().putRolePolicy(input);
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },
    read: async (key) => {
      const iam = iamClient();
      let output: GetRolePolicyOutput;
      try {
        output = await iam.getRolePolicy(key);
      } catch (error) {
        const known = matchError(error, iam.getRolePolicy);
        if (known?.kind === "not found") {
          throw new ResourceNotFoundError("Lambda role policy was not found", {
            cause: error,
          });
        }
        throw mapToStandardError(error, { known });
      }
      // GetRolePolicy returns the names in the letter case of the request,
      // so the key's names are returned as they are.
      return {
        ...key,
        PolicyDocument: decodePolicyDocument(output.PolicyDocument),
      };
    },
    // PutRolePolicy replaces the whole document, so a removed statement is
    // removed from AWS too.
    update: async (key, _patch, params) => {
      const input = putRolePolicyInput({ ...params, ...key });
      try {
        await iamClient().putRolePolicy(input);
      } catch (error) {
        throw mapToStandardError(error);
      }
    },
    delete: async (key) => {
      const iam = iamClient();
      try {
        await iam.deleteRolePolicy(key);
      } catch (error) {
        const known = matchError(error, iam.deleteRolePolicy);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<LambdaRolePolicyDependencies>()
  .deriveParams(() => ({}));

export type LambdaRolePolicyInstance = InstanceType<typeof LambdaRolePolicy>;

// IAM rejects a document with no statements as malformed, without naming the
// policy, so this throws a clearer error first.
function putRolePolicyInput(
  params: LambdaRolePolicyParams,
): PutRolePolicyInput {
  if (params.PolicyDocument.Statement.length === 0) {
    throw new Error(
      `Role policy ${params.PolicyName} has no statements. IAM does not accept an empty policy document.`,
    );
  }
  return { ...params, PolicyDocument: JSON.stringify(params.PolicyDocument) };
}

/**
 * IAM returns policy documents URL-encoded (RFC 3986). A single statement
 * object is put in an array, so it compares equal to the same statement in
 * config.
 */
function decodePolicyDocument(document: string): PolicyDocument {
  const decoded = JSON.parse(decodeURIComponent(document));
  if (decoded?.Statement && !Array.isArray(decoded.Statement)) {
    decoded.Statement = [decoded.Statement];
  }
  return decoded;
}
