// Checking level: untested
import { randomUUID } from "node:crypto";
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { refusePlainSecret } from "src/resources/utils/config-params";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { secretsManagerClient } from "./client";
import { SecretsManagerSecret } from "./secrets-manager-secret";
import {
  findSecret,
  missingSecret,
  refusePendingRotation,
  secretArn,
  versionWith,
} from "./shared";

export type SecretsManagerSecretVersionSchema = {
  Key: { SecretARN: string };
  CreateParams: { SecretARN: string; SecretString: string };
  UpdateParams: { SecretString: string };
  ReadResult: { VersionId: string };
};

const secretsManagerSecretVersion = resource<SecretsManagerSecretVersionSchema>(
  {
    type: "aws/secrets-manager/SecretsManagerSecretVersion",
    provider: "@notation/aws/resources/secrets-manager",
    deletes: false,
    untested: true,
    // PutSecretValue takes the place of a value that exists, whoever wrote it.
    requireCreateResult: true,
    // The value belongs to the secret, and is lost with it.
    blocksDeleteOf: [SecretsManagerSecret.type],
  },
);

const secretsManagerSecretVersionSchema =
  secretsManagerSecretVersion.defineSchema({
    /** The whole ARN of the secret, with the 6 characters at its end. */
    SecretARN: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: secretArn,
    },
    /** The value, which has to be a credential. State never holds it. */
    SecretString: {
      propertyType: "param",
      presence: "required",
      sensitive: true,
      value: v.pipe(v.string(), v.minLength(1), v.maxLength(65_536)),
    },
    /** The ID of the version that is current, also if a rotation made it. */
    VersionId: {
      propertyType: "computed",
      presence: "required",
      value: v.string(),
    },
  } as const);

/**
 * Untested. Replacement is disabled. The current value of a secret. A new
 * credential makes a new version, and AWS keeps the one before it with the label
 * `AWSPREVIOUS`. Create fails when the secret has a value. Update fails when
 * something else, such as a rotation, has changed the value since. Delete
 * leaves the value in place, because AWS can only delete it with the secret.
 *
 * Follows the blueprint `aws/secrets-manager/secret-version` at version 1.0.0.
 */
export const SecretsManagerSecretVersion =
  secretsManagerSecretVersionSchema.defineOperations({
    create: async ({ SecretARN, SecretString }) => {
      const secret = await findSecret(SecretARN);
      if (!secret) throw missingSecret(SecretARN);
      refusePendingRotation(secret);
      const current = versionWith(secret, "AWSCURRENT");
      if (current !== undefined && current !== FIRST_VERSION) {
        throw new Error(
          `The secret ${SecretARN} already has a value, which Notation would replace. Use a secret without a value, or leave SecretsManagerSecretVersion out of your code.`,
        );
      }
      try {
        // If an interrupted create already stored the value, this changes
        // nothing. AWS refuses another value for the same ID.
        await putValue(SecretARN, SecretString, FIRST_VERSION);
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") {
          throw new Error(
            `An earlier deploy already stored another value in the secret ${SecretARN}, and Notation can't confirm that this deployment made it. Use the same value again, or a secret without a value.`,
            { cause: error },
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async ({ SecretARN }) => {
      const secret = await findSecret(SecretARN);
      const VersionId = secret && versionWith(secret, "AWSCURRENT");
      if (!VersionId) {
        throw new ResourceNotFoundError(
          "SecretsManagerSecretVersion was not found",
        );
      }
      return { SecretARN, VersionId };
    },

    update: async ({ SecretARN }, _patch, { SecretString }) => {
      // A credential that didn't change is undefined.
      if (SecretString === undefined) return;
      const secret = await findSecret(SecretARN);
      if (!secret) throw missingSecret(SecretARN);
      refusePendingRotation(secret);
      const current = versionWith(secret, "AWSCURRENT");
      if (current !== undefined && !current.startsWith(OUR_VERSIONS)) {
        throw new Error(
          `The value of the secret ${SecretARN} was changed outside Notation, such as by a rotation, and deploy would replace it. To keep that value, remove SecretsManagerSecretVersion from your code. The value stays in the secret.`,
        );
      }
      try {
        await putValue(SecretARN, SecretString, OUR_VERSIONS + randomUUID());
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    // AWS refuses to take the label AWSCURRENT from a version without giving it
    // to another one, and has no call that deletes a version.
    delete: async () => {},

    deriveParams: ({ config }) => {
      refusePlainSecret(config, "SecretString");
      return {};
    },
  });

export type SecretsManagerSecretVersionInstance = InstanceType<
  typeof SecretsManagerSecretVersion
>;

/** How the ID of a version starts that Notation wrote. */
const OUR_VERSIONS = "notation-";

/** The ID of the first version, always the same. AWS needs 32 characters. */
const FIRST_VERSION = `${OUR_VERSIONS}first-version-of-this-secret`;

const putValue = (SecretId: string, SecretString: string, token: string) =>
  secretsManagerClient().putSecretValue({
    SecretId,
    SecretString,
    // It becomes the ID of the version.
    ClientRequestToken: token,
  });
