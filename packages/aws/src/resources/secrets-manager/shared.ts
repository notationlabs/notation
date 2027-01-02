import * as v from "valibot";
import type { DescribeSecretOutput } from "@notation/blueprints-aws-secrets-manager";
import { matchError } from "@notation/blueprints-core";
import { mapToStandardError } from "src/resources/utils/errors";
import { secretsManagerClient } from "./client";

/** The whole ARN of a secret, with the 6 characters at its end. */
export const secretArn = v.pipe(
  v.string(),
  v.regex(
    /^arn:[^:]+:secretsmanager:[^:]+:\d{12}:secret:.+$/,
    "Expected the whole ARN of the secret",
  ),
);

/**
 * Describes a secret, without its value. Returns undefined if the secret
 * doesn't exist or AWS is about to delete it.
 */
export async function findSecret(
  SecretARN: string,
): Promise<DescribeSecretOutput | undefined> {
  const secretsManager = secretsManagerClient();
  let secret;
  try {
    secret = await secretsManager.describeSecret({ SecretId: SecretARN });
  } catch (error) {
    const known = matchError(error, secretsManager.describeSecret);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
  // AWS also accepts a part of an ARN, which can later mean another secret.
  if (secret.ARN !== SecretARN) {
    throw new Error(
      `Expected the whole ARN of the secret, ${secret.ARN}, but got ${SecretARN}`,
    );
  }
  return secret.DeletedDate == null ? secret : undefined;
}

export const missingSecret = (SecretARN: string) =>
  new Error(
    `The secret ${SecretARN} doesn't exist, or AWS is about to delete it.`,
  );

/** The ID of the version with the label. A label is on one version at most. */
export const versionWith = (
  secret: DescribeSecretOutput,
  label: string,
): string | undefined =>
  Object.entries(secret.VersionIdsToStages ?? {}).find(([, labels]) =>
    (labels as unknown as string[]).includes(label),
  )?.[0];

/**
 * Says why a rotation that runs, or one that failed, gets in the way, or
 * returns undefined. A rotation may have changed the password in the database
 * already, while only its pending version has the new one.
 */
export function pendingRotation(
  secret: DescribeSecretOutput,
): string | undefined {
  const pending = versionWith(secret, "AWSPENDING");
  if (!pending || pending === versionWith(secret, "AWSCURRENT")) {
    return undefined;
  }
  return `A rotation of the secret ${secret.ARN} is running or has failed. Its new value is in the version ${pending} with the label AWSPENDING. Wait for the rotation, or finish it yourself and remove the label. Then try again.`;
}

export function refusePendingRotation(secret: DescribeSecretOutput): void {
  const reason = pendingRotation(secret);
  if (reason) throw new Error(reason);
}
