// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { remove } from "src/resources/utils/calls";
import { explainUnsetSettings } from "src/resources/utils/unset-settings";
import { secretsManagerClient } from "./client";
import { SecretsManagerSecret } from "./secrets-manager-secret";
import {
  findSecret,
  missingSecret,
  pendingRotation,
  refusePendingRotation,
  secretArn,
} from "./shared";

const rotationRules = v.pipe(
  v.strictObject({
    /** How many days after the last rotation the next one starts. */
    AutomaticallyAfterDays: v.optional(
      v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(1_000)),
    ),
    /** A `rate()` or `cron()` schedule in UTC. */
    ScheduleExpression: v.optional(
      v.pipe(
        v.string(),
        v.maxLength(256),
        v.regex(/^(rate|cron)\(.+\)$/, "Expected rate(...) or cron(...)"),
      ),
    ),
    /** How long the window for a rotation is, such as `3h`. */
    Duration: v.optional(
      v.pipe(
        v.string(),
        v.regex(/^\d{1,2}h$/, "Expected a number of hours, such as 3h"),
      ),
    ),
  }),
  v.check(
    ({ AutomaticallyAfterDays, ScheduleExpression }) =>
      (AutomaticallyAfterDays === undefined) !==
      (ScheduleExpression === undefined),
    "Expected either AutomaticallyAfterDays or ScheduleExpression",
  ),
);

type RotationRules = v.InferOutput<typeof rotationRules>;

export type SecretsManagerRotationUpdateParams = {
  RotationLambdaARN: string;
  RotationRules: RotationRules;
};

export type SecretsManagerRotationSchema = {
  Key: { SecretARN: string };
  CreateParams: { SecretARN: string } & SecretsManagerRotationUpdateParams;
  UpdateParams: SecretsManagerRotationUpdateParams;
  ReadResult: {};
};

const secretsManagerRotation = resource<SecretsManagerRotationSchema>({
  type: "aws/secrets-manager/SecretsManagerRotation",
  provider: "@notation/aws/resources/secrets-manager",
  deletes: false,
  untested: true,
  // RotateSecret replaces a rotation that exists, whoever set it up.
  requireCreateResult: true,
  // The rotation belongs to the secret, and is lost with it.
  blocksDeleteOf: [SecretsManagerSecret.type],
});

const secretsManagerRotationSchema = secretsManagerRotation.defineSchema({
  /** The whole ARN of the secret, with the 6 characters at its end. */
  SecretARN: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: secretArn,
  },
  /** The function that changes the value of the secret. */
  RotationLambdaARN: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.maxLength(2_048),
      v.regex(
        /^arn:[^:]+:lambda:[^:]+:\d{12}:function:[a-zA-Z0-9-_]+(:[a-zA-Z0-9-_]+)?$/,
        "Expected the ARN of a Lambda function",
      ),
    ),
  },
  /** When the rotations run. */
  RotationRules: {
    propertyType: "param",
    presence: "required",
    value: rotationRules,
  },
} as const);

/**
 * Untested. Replacement is disabled. The automatic rotation of a secret by a
 * Lambda function. Deploy never rotates the secret itself: a create or an
 * update only sets the schedule. Create fails when the secret has a rotation.
 * Delete stops the rotations and leaves the value as it is.
 *
 * Follows the blueprint `aws/secrets-manager/rotation` at version 1.0.0.
 */
export const SecretsManagerRotation =
  secretsManagerRotationSchema.defineOperations({
    // Secrets Manager has no conditional write for a rotation. One that someone
    // sets up between the read and the call is lost.
    create: async (params) => {
      const secret = await findSecret(params.SecretARN);
      if (!secret) throw missingSecret(params.SecretARN);
      if (secret.RotationEnabled) {
        throw new Error(
          `The secret ${params.SecretARN} already has a rotation, and Notation can't confirm that this deployment set it up. If an earlier deploy was interrupted, it may have done so. Cancel the rotation and deploy again only if nothing else manages it.`,
        );
      }
      if (
        secret.ExternalSecretRotationRoleArn ||
        secret.ExternalSecretRotationMetadata?.length
      ) {
        throw new Error(
          `The secret ${params.SecretARN} is rotated by a partner. SecretsManagerRotation only supports rotation by a Lambda function.`,
        );
      }
      refusePendingRotation(secret);
      try {
        await rotate(params);
      } catch (error) {
        const known = matchError(error);
        throw mapToStandardCreateError(error, { known });
      }
    },

    // AWS keeps the settings of a rotation that is off.
    read: async ({ SecretARN }, _context, params) => {
      const secret = await findSecret(SecretARN);
      if (!secret?.RotationEnabled) {
        throw new ResourceNotFoundError("SecretsManagerRotation was not found");
      }
      return {
        SecretARN,
        RotationLambdaARN: secret.RotationLambdaARN,
        RotationRules: rulesOf(secret.RotationRules, params?.RotationRules),
      };
    },

    update: async (key, _patch, params) => {
      const secret = await findSecret(key.SecretARN);
      if (!secret) throw missingSecret(key.SecretARN);
      refusePendingRotation(secret);
      const unset = unsetDuration(secret.RotationRules, params.RotationRules);
      try {
        await rotate({
          ...params,
          ...key,
          RotationRules: { ...params.RotationRules, ...unset },
        });
      } catch (error) {
        throw explainUnsetSettings(mapToStandardError(error), unset);
      }
    },

    delete: async ({ SecretARN }) => {
      const secret = await findSecret(SecretARN);
      if (!secret?.RotationEnabled) return;
      const pending = pendingRotation(secret);
      if (pending) throw new ResourceDeletionRefusedError(pending);
      await remove(() =>
        secretsManagerClient().cancelRotateSecret({ SecretId: SecretARN }),
      );
    },

    rejectChange: (previous, desired) => {
      if (!desired || isUnknownAfterApply(desired.RotationRules)) {
        return undefined;
      }
      return previous.RotationRules?.Duration !== undefined &&
        desired.RotationRules.Duration === undefined
        ? "AWS doesn't say that it removes the Duration of a rotation when an update leaves it out. Set the value that you want instead."
        : undefined;
    },
  });

export type SecretsManagerRotationInstance = InstanceType<
  typeof SecretsManagerRotation
>;

/** AWS rotates the secret at once by default, which its apps may not expect. */
const rotate = (params: SecretsManagerRotationSchema["CreateParams"]) =>
  secretsManagerClient().rotateSecret({
    SecretId: params.SecretARN,
    RotationLambdaARN: params.RotationLambdaARN,
    RotationRules: params.RotationRules,
    RotateImmediately: false,
  });

/**
 * Returns the live duration if config sets none, because AWS doesn't say what an
 * update that leaves it out does. With another schedule, the window could run
 * into the next one, which AWS refuses.
 */
function unsetDuration(
  live: RotationRules | undefined,
  wanted: RotationRules,
): { Duration?: string } {
  return live?.Duration &&
    wanted.Duration === undefined &&
    sameValue(rulesOf(live, wanted), wanted)
    ? { Duration: live.Duration }
    : {};
}

/**
 * Leaves out the days that AWS calculates from an expression, and a duration
 * that config doesn't set, because it could be AWS's default.
 */
function rulesOf(
  live: RotationRules | undefined,
  wanted: RotationRules | undefined,
): RotationRules {
  const { AutomaticallyAfterDays, ScheduleExpression, Duration } = live ?? {};
  return {
    ...(ScheduleExpression
      ? { ScheduleExpression }
      : AutomaticallyAfterDays !== undefined && { AutomaticallyAfterDays }),
    ...(Duration && wanted?.Duration !== undefined && { Duration }),
  };
}
