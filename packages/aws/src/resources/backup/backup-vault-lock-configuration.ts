// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { isSet, knownValue } from "src/resources/utils/config-params";
import { BackupVault } from "./backup-vault";
import { backupClient } from "./client";
import {
  acceptPermanentLock,
  describeVault,
  notOurs,
  PERMANENT_LOCK,
  putVault,
  removeVault,
  vaultNameParam,
} from "./shared";

export type BackupVaultLockConfigurationUpdateParams = {
  MinRetentionDays?: number | null;
  MaxRetentionDays?: number | null;
  ChangeableForDays?: number;
  AcceptPermanentLock?: true;
};

export type BackupVaultLockConfigurationSchema = {
  Key: { BackupVaultName: string };
  CreateParams: {
    BackupVaultName: string;
  } & BackupVaultLockConfigurationUpdateParams;
  UpdateParams: BackupVaultLockConfigurationUpdateParams;
  ReadResult: { LockDate?: string };
};

const backupVaultLockConfiguration =
  resource<BackupVaultLockConfigurationSchema>({
    type: "aws/backup/BackupVaultLockConfiguration",
    provider: "@notation/aws/resources/backup",
    deletes: "protection of the recovery points in the vault",
    untested: true,
    // PutBackupVaultLockConfiguration replaces the lock of someone else.
    requireCreateResult: true,
    // The lock belongs to the vault, and is lost with it.
    blocksDeleteOf: [BackupVault.type],
  });

const days = (min: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(36_500));

const backupVaultLockConfigurationSchema =
  backupVaultLockConfiguration.defineSchema({
    BackupVaultName: vaultNameParam,
    /** AWS refuses new backups that are kept for a shorter time. */
    MinRetentionDays: {
      propertyType: "param",
      presence: "optional",
      default: null,
      value: v.nullable(days(1)),
    },
    /** AWS refuses new backups that are kept for a longer time. */
    MaxRetentionDays: {
      propertyType: "param",
      presence: "optional",
      default: null,
      value: v.nullable(days(1)),
    },
    /**
     * Makes this a compliance lock, which nobody can change or remove after
     * this many days. Without it, this is a governance lock.
     */
    ChangeableForDays: {
      propertyType: "param",
      presence: "optional",
      value: days(3),
    },
    /** Required with ChangeableForDays. */
    AcceptPermanentLock: acceptPermanentLock,
    /** When a compliance lock becomes permanent, such as `2027-03-01T09:00:00.000Z`. */
    LockDate: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const);

/**
 * Untested. Replacement is disabled. The lock of a backup vault, which keeps
 * anyone from deleting its recovery points early. AWS Backup keeps one lock for
 * each vault. Create fails when the vault has one. Delete succeeds when the lock
 * or the vault is already gone, and fails when the lock is permanent. If someone
 * else locks the vault between the read and the create, deploy replaces the
 * lock.
 *
 * Follows the blueprint `aws/backup/vault-lock-configuration` at version 1.0.0.
 */
export const BackupVaultLockConfiguration =
  backupVaultLockConfigurationSchema.defineOperations({
    create: async (params) => {
      checkLock(params);
      const live = await describeVault(params.BackupVaultName);
      if (live?.Locked) throw notOurs(params.BackupVaultName, "a lock");
      await putLock(params, "create");
    },

    read: async ({ BackupVaultName }, _context, params) => {
      const live = await describeVault(BackupVaultName);
      if (!live?.Locked) {
        throw new ResourceNotFoundError(
          "BackupVaultLockConfiguration was not found",
        );
      }
      return {
        BackupVaultName,
        MinRetentionDays: live.MinRetentionDays ?? null,
        MaxRetentionDays: live.MaxRetentionDays ?? null,
        LockDate: live.LockDate?.toISOString(),
        // AWS doesn't return the days. Without a date, this is no longer a
        // compliance lock.
        ...(params?.ChangeableForDays && !live.LockDate
          ? { ChangeableForDays: null }
          : {}),
      };
    },

    // An update replaces the whole lock.
    update: async ({ BackupVaultName }, patch, params) => {
      if (Object.keys(patch).every((name) => name === "AcceptPermanentLock")) {
        return;
      }
      checkLock(params);
      const live = await describeVault(BackupVaultName);
      const date = live?.LockDate;
      if (date && isPast(date)) {
        throw new Error(
          `The lock of the backup vault ${BackupVaultName} became permanent on ${date.toISOString()}, and nobody can change it. Set your code back to the lock that the vault has.`,
        );
      }
      if (date && params.ChangeableForDays === undefined) {
        throw new Error(
          `Someone made the lock of the backup vault ${BackupVaultName} a compliance lock, which becomes permanent on ${date.toISOString()}. Notation can't confirm that an update turns it back into a governance lock. Remove the lock in AWS Backup before that date, then deploy again.`,
        );
      }
      await putLock({ ...params, BackupVaultName }, "update");
    },

    delete: async ({ BackupVaultName }) => {
      const live = await describeVault(BackupVaultName);
      if (!live?.Locked) return;
      if (live.LockDate && isPast(live.LockDate)) {
        throw new ResourceDeletionRefusedError(
          `The lock of the backup vault ${BackupVaultName} became permanent on ${live.LockDate.toISOString()}, and nobody can remove it. Keep this resource in your code.`,
        );
      }
      await removeVault(BackupVaultName, () =>
        backupClient().deleteBackupVaultLockConfiguration({ BackupVaultName }),
      );
    },

    rejectChange: (previous, desired, { replace }) =>
      !replace &&
      desired &&
      !isUnknownAfterApply(desired.ChangeableForDays) &&
      previous.ChangeableForDays !== undefined &&
      desired.ChangeableForDays === undefined
        ? "Notation can't confirm that an update turns a compliance lock into a governance lock. Before the LockDate, delete this resource from your code and deploy, then add it again without ChangeableForDays. After the LockDate, nobody can remove the lock, so set ChangeableForDays back."
        : undefined,

    deriveParams: ({ config }) => {
      checkLock({
        MinRetentionDays: knownValue(config, "MinRetentionDays"),
        MaxRetentionDays: knownValue(config, "MaxRetentionDays"),
        ChangeableForDays: knownValue(config, "ChangeableForDays"),
        // A value that isn't known yet is checked before the call.
        AcceptPermanentLock: isSet(config, "AcceptPermanentLock") || undefined,
      });
      return {};
    },
  });

export type BackupVaultLockConfigurationInstance = InstanceType<
  typeof BackupVaultLockConfiguration
>;

const isPast = (date: Date) => date.getTime() <= Date.now();

/** Throws if the settings don't fit together. */
function checkLock({
  MinRetentionDays: min,
  MaxRetentionDays: max,
  ChangeableForDays,
  AcceptPermanentLock,
}: BackupVaultLockConfigurationUpdateParams): void {
  if (ChangeableForDays !== undefined && !AcceptPermanentLock) {
    throw new Error(
      `ChangeableForDays makes a compliance lock, which is permanent after ${ChangeableForDays} days. ${PERMANENT_LOCK} Otherwise, remove ChangeableForDays.`,
    );
  }
  if (min != null && max != null && min > max) {
    throw new Error(
      `MinRetentionDays is ${min}, and can't be more than MaxRetentionDays, which is ${max}.`,
    );
  }
}

const putLock = (
  params: BackupVaultLockConfigurationSchema["CreateParams"],
  operation: "create" | "update",
) =>
  putVault(
    params.BackupVaultName,
    () =>
      backupClient().putBackupVaultLockConfiguration({
        BackupVaultName: params.BackupVaultName,
        MinRetentionDays: params.MinRetentionDays ?? undefined,
        MaxRetentionDays: params.MaxRetentionDays ?? undefined,
        ChangeableForDays: params.ChangeableForDays,
      }),
    operation,
  );
