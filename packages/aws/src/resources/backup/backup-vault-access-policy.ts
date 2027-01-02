// Checking level: untested
import { resource, ResourceNotFoundError } from "@notation/resource";
import {
  samePolicy,
  type BucketPolicyDocument,
} from "src/resources/s3-policy-document";
import { resourcePolicyValue } from "src/resources/utils/resource-policy";
import { BackupVault } from "./backup-vault";
import { backupClient } from "./client";
import {
  notOurs,
  putVault,
  readVault,
  removeVault,
  vaultNameParam,
} from "./shared";

/** A policy document has the same form as that of an S3 bucket. */
export type BackupVaultAccessPolicyDocument = BucketPolicyDocument;

export type BackupVaultAccessPolicySchema = {
  Key: { BackupVaultName: string };
  CreateParams: {
    BackupVaultName: string;
    Policy: BackupVaultAccessPolicyDocument;
  };
  UpdateParams: { Policy: BackupVaultAccessPolicyDocument };
  ReadResult: {};
};

const backupVaultAccessPolicy = resource<BackupVaultAccessPolicySchema>({
  type: "aws/backup/BackupVaultAccessPolicy",
  provider: "@notation/aws/resources/backup",
  deletes: false,
  untested: true,
  // PutBackupVaultAccessPolicy replaces a policy that exists, whoever wrote it.
  requireCreateResult: true,
  // The policy belongs to the vault, and is lost with it.
  blocksDeleteOf: [BackupVault.type],
});

const backupVaultAccessPolicySchema = backupVaultAccessPolicy.defineSchema({
  BackupVaultName: vaultNameParam,
  /** The whole policy of the vault. */
  Policy: {
    propertyType: "param",
    presence: "required",
    value: resourcePolicyValue,
  },
} as const);

/**
 * Untested. Replacement is disabled. The policy of a backup vault, which says
 * who can use it. AWS Backup keeps one policy for each vault. Create fails when
 * the vault has one. Delete succeeds when the policy or the vault is already
 * gone. If someone else writes a policy between the read and the create, deploy
 * replaces it.
 *
 * Follows the blueprint `aws/backup/vault-access-policy` at version 1.0.0.
 */
export const BackupVaultAccessPolicy =
  backupVaultAccessPolicySchema.defineOperations({
    create: async ({ BackupVaultName, Policy }) => {
      if (await getPolicy(BackupVaultName)) {
        throw notOurs(BackupVaultName, "an access policy");
      }
      await putPolicy(BackupVaultName, Policy, "create");
    },

    // AWS can return a document in another form. The document of config is
    // returned if the vault has the same policy.
    read: async ({ BackupVaultName }, _context, params) => {
      const live = await getPolicy(BackupVaultName);
      if (!live) {
        throw new ResourceNotFoundError(
          "BackupVaultAccessPolicy was not found",
        );
      }
      const sent = params?.Policy;
      return {
        BackupVaultName,
        Policy: sent && samePolicy(live, sent) ? sent : live,
      };
    },

    update: ({ BackupVaultName }, _patch, { Policy }) =>
      putPolicy(BackupVaultName, Policy, "update"),

    delete: ({ BackupVaultName }) =>
      removeVault(BackupVaultName, () =>
        backupClient().deleteBackupVaultAccessPolicy({ BackupVaultName }),
      ),
  });

export type BackupVaultAccessPolicyInstance = InstanceType<
  typeof BackupVaultAccessPolicy
>;

const putPolicy = (
  BackupVaultName: string,
  policy: BackupVaultAccessPolicyDocument,
  operation: "create" | "update",
) =>
  putVault(
    BackupVaultName,
    () =>
      backupClient().putBackupVaultAccessPolicy({
        BackupVaultName,
        Policy: JSON.stringify(policy),
      }),
    operation,
  );

async function getPolicy(
  BackupVaultName: string,
): Promise<BackupVaultAccessPolicyDocument | undefined> {
  const output = await readVault(BackupVaultName, () =>
    backupClient().getBackupVaultAccessPolicy({ BackupVaultName }),
  );
  if (!output?.Policy) return undefined;
  const document = JSON.parse(output.Policy);
  return { ...document, Statement: [document.Statement].flat() };
}
