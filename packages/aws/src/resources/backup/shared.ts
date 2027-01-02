import * as v from "valibot";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type { DescribeBackupVaultOutput } from "@notation/blueprints-aws-backup";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { backupClient } from "./client";

/** The name of a vault, as the key of a resource. */
export const vaultNameParam = {
  propertyType: "param",
  presence: "required",
  immutable: true,
  primaryKey: true,
  value: v.pipe(
    v.string(),
    v.regex(
      /^[a-zA-Z0-9_-]{2,50}$/,
      "Expected 2 to 50 letters, digits, hyphens and underscores",
    ),
  ),
} as const;

/** Whether the account has the vault, or undefined if AWS doesn't say. */
async function vaultExists(name: string): Promise<boolean | undefined> {
  let NextToken: string | undefined;
  do {
    let page;
    try {
      page = await backupClient().listBackupVaults({ NextToken });
    } catch {
      return undefined;
    }
    if (page.BackupVaultList?.some((vault) => vault.BackupVaultName === name)) {
      return true;
    }
    NextToken = page.NextToken || undefined;
  } while (NextToken);
  return false;
}

/**
 * Whether the error means that the vault is missing. AWS Backup then answers
 * AccessDeniedException, as it does without a permission, so only the list of
 * the vaults can tell.
 */
const vaultIsMissing = async (name: string, error: unknown) =>
  errorMetadata(error)?.code === "AccessDeniedException" &&
  (await vaultExists(name)) === false;

/**
 * Returns what `call` reads of a vault, or undefined if the vault or that part
 * of it doesn't exist.
 */
export async function readVault<T>(
  name: string,
  call: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "not found" || (await vaultIsMissing(name, error))) {
      return undefined;
    }
    throw mapToStandardError(error, { known });
  }
}

export const describeVault = (
  BackupVaultName: string,
): Promise<DescribeBackupVaultOutput | undefined> =>
  readVault(BackupVaultName, () =>
    backupClient().describeBackupVault({ BackupVaultName }),
  );

/** Makes a call that sets a part of a vault. */
export async function putVault(
  name: string,
  call: () => Promise<unknown>,
  operation: "create" | "update",
): Promise<void> {
  try {
    await call();
  } catch (error) {
    if (await vaultIsMissing(name, error)) {
      throw new Error(`The backup vault ${name} doesn't exist`, {
        cause: error,
      });
    }
    throw operation === "create"
      ? mapToStandardCreateError(error)
      : mapToStandardError(error);
  }
}

/** Removes a part of a vault. Succeeds when it or the vault is already gone. */
export const removeVault = async (
  name: string,
  call: () => Promise<unknown>,
): Promise<void> => void (await readVault(name, call));

/** The error for a part of a vault that deploy didn't create. */
export const notOurs = (name: string, part: string) =>
  new Error(
    `The backup vault ${name} already has ${part}, and Notation can't confirm that this deployment created it. AWS Backup keeps one for each vault. If you changed the ID of the resource in your code, change it back. Otherwise, copy what you need into your code, delete it in AWS Backup and deploy again.`,
  );

/** What a config needs before deploy makes a lock that nobody can remove. */
export const PERMANENT_LOCK =
  "Nobody can remove this lock, not even AWS, and nobody can delete a backup in the vault before the end of its retention. If you accept this, set AcceptPermanentLock to true.";

export const acceptPermanentLock = {
  propertyType: "param",
  presence: "optional",
  value: v.literal(true),
} as const;
