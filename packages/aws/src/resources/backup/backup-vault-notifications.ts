// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { GetBackupVaultNotificationsOutput } from "@notation/blueprints-aws-backup";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings } from "src/resources/utils/settings";
import { BackupVault } from "./backup-vault";
import { backupClient } from "./client";
import {
  notOurs,
  putVault,
  readVault,
  removeVault,
  vaultNameParam,
} from "./shared";

const values = (
  await optionalPackage(
    "backup",
    () => import("@notation/blueprints-aws-backup/vault-notifications"),
  )
).values;

const reportsInS3 = v.strictObject({
  BucketName: v.string(),
  KeyPrefix: v.optional(v.pipe(v.string(), v.maxLength(200))),
  /** The account that must own the bucket. */
  ExpectedBucketOwner: v.pipe(
    v.string(),
    v.regex(/^\d{12}$/, "Expected an account ID"),
  ),
  ResourceTypes: v.pipe(v.array(v.string()), v.minLength(1)),
});

export type BackupVaultNotificationsUpdateParams = {
  SNSTopicArn: string;
  BackupVaultEvents: (typeof values)["BackupVaultEvents"][number][];
  ReportsInS3?: v.InferOutput<typeof reportsInS3>;
};

export type BackupVaultNotificationsSchema = {
  Key: { BackupVaultName: string };
  CreateParams: {
    BackupVaultName: string;
  } & BackupVaultNotificationsUpdateParams;
  UpdateParams: BackupVaultNotificationsUpdateParams;
  ReadResult: {};
};

const backupVaultNotifications = resource<BackupVaultNotificationsSchema>({
  type: "aws/backup/BackupVaultNotifications",
  provider: "@notation/aws/resources/backup",
  deletes: false,
  untested: true,
  // PutBackupVaultNotifications replaces the settings of someone else.
  requireCreateResult: true,
  // The notifications belong to the vault, and are lost with it.
  blocksDeleteOf: [BackupVault.type],
});

const backupVaultNotificationsSchema = backupVaultNotifications.defineSchema({
  BackupVaultName: vaultNameParam,
  /** The topic that gets the events. Its policy must let AWS Backup publish. */
  SNSTopicArn: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  BackupVaultEvents: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.array(v.picklist(values.BackupVaultEvents)),
      v.minLength(1),
    ),
  },
  /** Reports about single files. Only for a local vault. */
  ReportsInS3: {
    propertyType: "param",
    presence: "optional",
    value: reportsInS3,
  },
} as const);

const SETTINGS = ["SNSTopicArn", "BackupVaultEvents", "ReportsInS3"] as const;

/**
 * Untested. Replacement is disabled. Sends the events of a backup vault to an
 * SNS topic. AWS Backup keeps one configuration for each vault. Create fails
 * when the vault has one. Delete succeeds when it or the vault is already gone.
 * If someone else writes one between the read and the create, deploy replaces
 * it.
 *
 * Follows the blueprint `aws/backup/vault-notifications` at version 1.0.0.
 */
export const BackupVaultNotifications =
  backupVaultNotificationsSchema.defineOperations({
    create: async ({ BackupVaultName, ...params }) => {
      if (await getNotifications(BackupVaultName)) {
        throw notOurs(BackupVaultName, "a notification configuration");
      }
      await putNotifications(BackupVaultName, params, "create");
    },

    read: async ({ BackupVaultName }, _context, params) => {
      const live = await getNotifications(BackupVaultName);
      if (!live) {
        throw new ResourceNotFoundError(
          "BackupVaultNotifications was not found",
        );
      }
      return {
        BackupVaultName,
        ...observedSettings<BackupVaultNotificationsUpdateParams>(
          SETTINGS,
          live as BackupVaultNotificationsUpdateParams,
          params,
        ),
      };
    },

    update: async ({ BackupVaultName }, _patch, params) => {
      const live = await getNotifications(BackupVaultName);
      await putNotifications(
        BackupVaultName,
        {
          ...params,
          // An update might remove the reports that someone else has set.
          ReportsInS3:
            params.ReportsInS3 ??
            (live?.ReportsInS3 as typeof params.ReportsInS3),
        },
        "update",
      );
    },

    delete: ({ BackupVaultName }) =>
      removeVault(BackupVaultName, () =>
        backupClient().deleteBackupVaultNotifications({ BackupVaultName }),
      ),

    rejectChange: (previous, desired, { replace }) =>
      !replace && desired && previous.ReportsInS3 && !desired.ReportsInS3
        ? "Notation can't confirm that AWS Backup removes ReportsInS3 when an update leaves it out. Set it back. To remove it, delete this resource from your code and deploy, then add it again without ReportsInS3."
        : undefined,
  });

export type BackupVaultNotificationsInstance = InstanceType<
  typeof BackupVaultNotifications
>;

/** Returns undefined when the vault has no notifications, or doesn't exist. */
async function getNotifications(
  BackupVaultName: string,
): Promise<GetBackupVaultNotificationsOutput | undefined> {
  const output = await readVault(BackupVaultName, () =>
    backupClient().getBackupVaultNotifications({ BackupVaultName }),
  );
  return output?.SNSTopicArn || output?.ReportsInS3 ? output : undefined;
}

const putNotifications = (
  BackupVaultName: string,
  params: BackupVaultNotificationsUpdateParams,
  operation: "create" | "update",
) =>
  putVault(
    BackupVaultName,
    () =>
      backupClient().putBackupVaultNotifications({
        BackupVaultName,
        SNSTopicArn: params.SNSTopicArn,
        BackupVaultEvents: params.BackupVaultEvents,
        ReportsInS3: params.ReportsInS3,
      }),
    operation,
  );
