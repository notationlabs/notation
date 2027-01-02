// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import { isSet, knownValue } from "src/resources/utils/config-params";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import {
  allTags,
  replaceTags,
  tagMap,
  tagsOfMap,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { checkState } from "src/resources/utils/wait";
import { backupClient } from "./client";
import {
  acceptPermanentLock,
  describeVault,
  PERMANENT_LOCK,
  putVault,
  removeVault,
  vaultNameParam,
} from "./shared";

const TYPES = [
  "BACKUP_VAULT",
  "LOGICALLY_AIR_GAPPED_BACKUP_VAULT",
  "LOCAL_BACKUP_VAULT",
] as const;

export type BackupVaultUpdateParams = {
  AcceptPermanentLock?: true;
  Tags?: Tags;
};

export type BackupVaultCreateParams = BackupVaultUpdateParams & {
  BackupVaultName: string;
  VaultType?: (typeof TYPES)[number];
  EncryptionKeyArn?: string;
  MinRetentionDays?: number;
  MaxRetentionDays?: number;
  ApplianceArn?: string;
};

export type BackupVaultSchema = {
  Key: { BackupVaultName: string };
  CreateParams: BackupVaultCreateParams;
  UpdateParams: BackupVaultUpdateParams;
  ReadResult: { BackupVaultArn: string };
};

const backupVault = resource<BackupVaultSchema>({
  type: "aws/backup/BackupVault",
  provider: "@notation/aws/resources/backup",
  // AWS refuses to delete a vault that has recovery points.
  deletes: "access policy, lock and notifications",
  untested: true,
  requireCreateResult: true,
});

const fixedParam = (name: string) => () =>
  `AWS Backup sets ${name} only when it creates a vault, and a new vault would have none of the recovery points in this one. Set ${name} back, or declare another vault with its own ID and name.`;

const fixed = (name: string) =>
  ({
    propertyType: "param",
    presence: "optional",
    immutable: true,
    rejectReplace: fixedParam(name),
  }) as const;

const backupVaultSchema = backupVault.defineSchema({
  BackupVaultName: {
    ...vaultNameParam,
    rejectReplace: fixedParam("BackupVaultName"),
  },
  /**
   * A logically air-gapped vault has a compliance lock from the start. A local
   * vault keeps backups on an appliance of yours.
   */
  VaultType: {
    ...fixed("VaultType"),
    default: "BACKUP_VAULT",
    value: v.picklist(TYPES),
  },
  /** The KMS key. Required for a local vault. */
  EncryptionKeyArn: { ...fixed("EncryptionKeyArn"), value: v.string() },
  /** Only for a logically air-gapped vault, which needs it. */
  MinRetentionDays: {
    ...fixed("MinRetentionDays"),
    value: v.pipe(v.number(), v.integer(), v.minValue(7)),
  },
  /** Only for a logically air-gapped vault, which needs it. */
  MaxRetentionDays: {
    ...fixed("MaxRetentionDays"),
    value: v.pipe(v.number(), v.integer(), v.minValue(7)),
  },
  /** Required for a logically air-gapped vault. */
  AcceptPermanentLock: acceptPermanentLock,
  /** The appliance of a local vault, which needs it. */
  ApplianceArn: { ...fixed("ApplianceArn"), value: v.string() },
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  BackupVaultArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

/**
 * Untested. Replacement is disabled. A vault, in which AWS Backup keeps recovery
 * points. Create fails when a vault has the name, and deploy doesn't take it
 * over. Delete succeeds when the vault is already gone, and fails while it has
 * recovery points, which deploy never deletes.
 *
 * Follows the blueprint `aws/backup/backup-vault` at version 1.0.0.
 */
export const BackupVault = backupVaultSchema.defineOperations({
  create: async (params) => {
    const { BackupVaultName, VaultType } = params;
    const taken = `AWS Backup already has a vault named ${BackupVaultName}, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, choose another name.`;
    if (await describeVault(BackupVaultName)) throw new Error(taken);
    const backup = backupClient();
    const common = {
      BackupVaultName,
      BackupVaultTags: tagMap(params.Tags),
      EncryptionKeyArn: params.EncryptionKeyArn,
    };
    try {
      if (VaultType === "LOGICALLY_AIR_GAPPED_BACKUP_VAULT") {
        await backup.createLogicallyAirGappedBackupVault({
          ...common,
          MinRetentionDays: params.MinRetentionDays!,
          MaxRetentionDays: params.MaxRetentionDays!,
        });
      } else if (VaultType === "LOCAL_BACKUP_VAULT") {
        await backup.createLocalBackupVault({
          ...common,
          ApplianceArn: params.ApplianceArn!,
          EncryptionKeyArn: params.EncryptionKeyArn!,
        });
      } else {
        await backup.createBackupVault(common);
      }
    } catch (error) {
      // A plain error, because deploy takes over a resource that is reported
      // as existing.
      if (matchError(error)?.kind === "already exists") {
        throw new Error(taken, { cause: error });
      }
      throw mapToStandardCreateError(error);
    }
  },

  // The params that can't change are left out.
  read: async ({ BackupVaultName }, context) => {
    const live = await describeVault(BackupVaultName);
    if (!live) throw new ResourceNotFoundError("BackupVault was not found");
    checkState(
      `the backup vault ${BackupVaultName}`,
      live.VaultState,
      { changing: ["CREATING"], failed: ["FAILED"] },
      context,
    );
    const BackupVaultArn = tagTarget(live.BackupVaultArn, "BackupVaultArn");
    return {
      BackupVaultName,
      BackupVaultArn,
      Tags: await listTags(BackupVaultName, BackupVaultArn),
    };
  },

  update: async ({ BackupVaultName }, patch, params, state) => {
    if (!("Tags" in patch)) return;
    const ResourceArn = tagTarget(state.BackupVaultArn, "BackupVaultArn");
    const current = await listTags(BackupVaultName, ResourceArn);
    const backup = backupClient();
    await putVault(
      BackupVaultName,
      () =>
        replaceTags(current, params.Tags ?? {}, {
          untag: (TagKeyList) =>
            backup.untagResource({ ResourceArn, TagKeyList }),
          tag: (tags) => backup.tagResource({ ResourceArn, Tags: tags }),
        }),
      "update",
    );
  },

  delete: async ({ BackupVaultName }) => {
    const live = await describeVault(BackupVaultName);
    if (!live) return;
    const points = live.NumberOfRecoveryPoints ?? 0;
    if (points > 0) throw hasPoints(BackupVaultName, `${points}`);
    try {
      await removeVault(BackupVaultName, () =>
        backupClient().deleteBackupVault({ BackupVaultName }),
      );
    } catch (error) {
      // The number can be out of date.
      if (errorMetadata(error)?.code !== "InvalidRequestException") throw error;
      throw new ResourceDeletionRefusedError(
        `AWS Backup refused to delete the vault ${BackupVaultName}: ${(error as Error).message}`,
        { cause: error },
      );
    }
  },

  rejectChange: (_previous, _desired, { replace }) =>
    replace
      ? "Replacing this BackupVault would delete its access policy, lock and notifications, and AWS Backup refuses to delete a vault that has recovery points."
      : undefined,

  deriveParams: ({ config }) => {
    checkVault(config);
    return {};
  },
});

export type BackupVaultInstance = InstanceType<typeof BackupVault>;

const hasPoints = (name: string, count: string) =>
  new ResourceDeletionRefusedError(
    `The backup vault ${name} has recovery points (${count}), and Notation doesn't delete backups. Delete them in AWS Backup if you don't need them, then delete the vault.`,
  );

/** Throws if the type of the vault and the other params don't fit together. */
function checkVault(config: Partial<BackupVaultCreateParams>): void {
  const type = knownValue(config, "VaultType") ?? "BACKUP_VAULT";
  // The type isn't known yet, so AWS checks it.
  if (isSet(config, "VaultType") && !knownValue(config, "VaultType")) return;
  const airGapped = type === "LOGICALLY_AIR_GAPPED_BACKUP_VAULT";
  const local = type === "LOCAL_BACKUP_VAULT";
  for (const name of ["MinRetentionDays", "MaxRetentionDays"] as const) {
    if (isSet(config, name) === airGapped) continue;
    throw new Error(
      airGapped
        ? `A logically air-gapped vault needs ${name}.`
        : `${name} is only for a logically air-gapped vault. For another vault, declare a BackupVaultLockConfiguration.`,
    );
  }
  if (isSet(config, "ApplianceArn") !== local) {
    throw new Error(
      local
        ? "A local vault needs ApplianceArn."
        : "ApplianceArn is only for a local vault.",
    );
  }
  if (local && !isSet(config, "EncryptionKeyArn")) {
    throw new Error("A local vault needs EncryptionKeyArn.");
  }
  if (airGapped && !isSet(config, "AcceptPermanentLock")) {
    throw new Error(
      `A logically air-gapped vault has a compliance lock from the start. ${PERMANENT_LOCK} Otherwise, choose another VaultType.`,
    );
  }
}

const listTags = async (name: string, ResourceArn: string): Promise<Tags> => {
  let tags: Tags = {};
  await putVault(
    name,
    async () => {
      tags = await allTags(async (NextToken) => {
        const output = await backupClient().listTags({
          ResourceArn,
          NextToken,
        });
        return { tags: tagsOfMap(output.Tags), next: output.NextToken };
      });
    },
    "update",
  );
  return tags;
};
