// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  samePolicy,
  type BucketPolicyDocument,
  type BucketPolicyStatement,
} from "src/resources/s3-policy-document";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { secretsManagerClient } from "./client";
import { SecretsManagerSecret } from "./secrets-manager-secret";

/** A policy document has the same form as that of an S3 bucket. */
export type SecretsManagerResourcePolicyDocument = BucketPolicyDocument;

export type SecretsManagerResourcePolicyUpdateParams = {
  ResourcePolicy: SecretsManagerResourcePolicyDocument;
  BlockPublicPolicy?: boolean;
};

export type SecretsManagerResourcePolicySchema = {
  Key: { SecretARN: string };
  CreateParams: {
    SecretARN: string;
  } & SecretsManagerResourcePolicyUpdateParams;
  UpdateParams: SecretsManagerResourcePolicyUpdateParams;
  ReadResult: {};
};

const secretsManagerResourcePolicy =
  resource<SecretsManagerResourcePolicySchema>({
    type: "aws/secrets-manager/SecretsManagerResourcePolicy",
    provider: "@notation/aws/resources/secrets-manager",
    deletes: false,
    untested: true,
    // PutResourcePolicy replaces a policy that exists, whoever wrote it.
    requireCreateResult: true,
    // The policy belongs to the secret, and is lost with it.
    blocksDeleteOf: [SecretsManagerSecret.type],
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
    Resource: v.optional(oneOrMore),
    NotResource: v.optional(oneOrMore),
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
      (["Principal", "Action", "Resource"] as const).every(
        (name) =>
          (entry[name] === undefined) !== (entry[`Not${name}`] === undefined),
      ),
    "Expected a Principal or NotPrincipal, an Action or NotAction, and a Resource or NotResource",
  ),
) as unknown as v.GenericSchema<BucketPolicyStatement>;

const secretsManagerResourcePolicySchema =
  secretsManagerResourcePolicy.defineSchema({
    /** The whole ARN of the secret, with the 6 characters at its end. */
    SecretARN: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^arn:[^:]+:secretsmanager:[^:]+:\d{12}:secret:.+$/,
          "Expected the ARN of a secret",
        ),
      ),
    },
    /** The whole policy of the secret. */
    ResourcePolicy: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.strictObject({
          Version: v.picklist(["2012-10-17", "2008-10-17"]),
          Id: v.optional(v.string()),
          Statement: v.pipe(v.array(statement), v.minLength(1)),
        }),
        v.check(
          (document) => JSON.stringify(document).length <= 20_480,
          "Expected a document of at most 20,480 characters",
        ),
      ),
    },
    /**
     * Whether AWS refuses a policy that gives broad access to the secret. AWS
     * only checks it when deploy writes the policy, and never returns it.
     */
    BlockPublicPolicy: {
      propertyType: "param",
      presence: "optional",
      value: v.boolean(),
      default: true,
    },
  } as const);

/**
 * Untested. Replacement is disabled. The policy of a Secrets Manager secret,
 * which says who else can use the secret. Secrets Manager lets its users write
 * one policy for each secret. Create fails when the secret has one. Delete
 * succeeds when the policy or the secret is already gone.
 *
 * Follows the blueprint `aws/secrets-manager/resource-policy` at version 1.0.0.
 */
export const SecretsManagerResourcePolicy =
  secretsManagerResourcePolicySchema.defineOperations({
    // Secrets Manager has no conditional write for a policy. A policy that
    // someone writes between the read and the put is lost.
    create: async (params) => {
      if (await getPolicy(params.SecretARN)) {
        throw new Error(
          `The secret ${params.SecretARN} already has a policy, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, copy the statements that you need into your code, delete the policy in Secrets Manager and deploy again.`,
        );
      }
      try {
        await putPolicy(params);
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    // AWS can return a document in another form. The document of config is
    // returned if the secret has the same policy.
    read: async ({ SecretARN }, _context, params) => {
      const live = await getPolicy(SecretARN);
      if (!live) {
        throw new ResourceNotFoundError(
          "SecretsManagerResourcePolicy was not found",
        );
      }
      const sent = params?.ResourcePolicy;
      return {
        SecretARN,
        ResourcePolicy: sent && samePolicy(live, sent) ? sent : live,
      };
    },

    update: async (key, _patch, params) => {
      try {
        await putPolicy({ ...params, ...key });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async ({ SecretARN }) => {
      const secretsManager = secretsManagerClient();
      try {
        await secretsManager.deleteResourcePolicy({ SecretId: SecretARN });
      } catch (error) {
        const known = matchError(error, secretsManager.deleteResourcePolicy);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  });

export type SecretsManagerResourcePolicyInstance = InstanceType<
  typeof SecretsManagerResourcePolicy
>;

/**
 * Returns undefined when the secret has no policy, or doesn't exist. Without a
 * name, the calls use the policy `default`, the only one that a user can write.
 */
async function getPolicy(
  SecretARN: string,
): Promise<SecretsManagerResourcePolicyDocument | undefined> {
  const secretsManager = secretsManagerClient();
  let output;
  try {
    output = await secretsManager.getResourcePolicy({ SecretId: SecretARN });
  } catch (error) {
    const known = matchError(error, secretsManager.getResourcePolicy);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
  // AWS also accepts a part of an ARN, which can later mean another secret.
  if (output.ARN !== SecretARN) {
    throw new Error(
      `Expected the whole ARN of the secret, ${output.ARN}, but got ${SecretARN}`,
    );
  }
  if (!output.ResourcePolicy) return undefined;
  const document = JSON.parse(output.ResourcePolicy);
  return { ...document, Statement: [document.Statement].flat() };
}

const putPolicy = (
  params: SecretsManagerResourcePolicySchema["CreateParams"],
) =>
  secretsManagerClient().putResourcePolicy({
    SecretId: params.SecretARN,
    ResourcePolicy: JSON.stringify(params.ResourcePolicy),
    BlockPublicPolicy: params.BlockPublicPolicy ?? true,
  });
