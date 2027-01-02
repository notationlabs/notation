// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { BackupPolicyStatus } from "@notation/blueprints-aws-efs/backup-policy";
import { mapToStandardError } from "src/resources/utils/errors";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { efsClient } from "./client";
import { EFSFileSystem } from "./efs-file-system";
import {
  fileSystemId,
  otherFileSystem,
  sendChange,
  sendCreate,
  sendDelete,
} from "./shared";

type Status = "ENABLED" | "DISABLED";

export type EFSBackupPolicySchema = {
  Key: { FileSystemId: string };
  CreateParams: { FileSystemId: string; Status: Status };
  UpdateParams: { Status: Status };
  ReadResult: {};
};

const efsBackupPolicy = resource<EFSBackupPolicySchema>({
  type: "aws/efs/EFSBackupPolicy",
  provider: "@notation/aws/resources/efs",
  deletes: "future automatic backups",
  untested: true,
  // PutBackupPolicy changes the setting, whoever made it.
  requireCreateResult: true,
  // The setting belongs to the file system, and is lost with it.
  blocksDeleteOf: [EFSFileSystem.type],
});

const efsBackupPolicySchema = efsBackupPolicy.defineSchema({
  FileSystemId: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: fileSystemId,
    rejectReplace: otherFileSystem("a backup policy"),
  },
  /** Whether AWS Backup makes automatic backups of the file system. */
  Status: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(["ENABLED", "DISABLED"]),
  },
} as const);

const CHANGING: BackupPolicyStatus[] = ["ENABLING", "DISABLING"];

/**
 * Untested. Replacement is disabled. Turns the automatic backups of a file
 * system on or off. Create fails when they are already on, and deploy doesn't
 * take them over. Delete turns off only the backups that this resource turned
 * on.
 *
 * Follows the blueprint `aws/efs/backup-policy` at version 1.0.0.
 */
export const EFSBackupPolicy = efsBackupPolicySchema.defineOperations({
  create: async ({ FileSystemId, Status }) => {
    const live = await findStatus(FileSystemId);
    if (live === "ENABLED" || live === "ENABLING") {
      throw new Error(
        `The automatic backups of the file system ${FileSystemId} are already on, and Notation can't confirm that this deployment turned them on. A later delete of this resource would turn them off. If you changed the ID of the resource in your code, change it back. Otherwise, remove this resource to keep the backups as they are, or turn them off in EFS and deploy again.`,
      );
    }
    await sendCreate(FileSystemId, () => put(FileSystemId, Status));
  },

  // The read waits for a new setting, and not the create, so that a deploy
  // that stops meanwhile has already recorded it.
  read: async ({ FileSystemId }, context) => {
    const Status = await findStatus(FileSystemId);
    if (!Status) {
      throw new ResourceNotFoundError("EFSBackupPolicy was not found");
    }
    checkSettled(FileSystemId, Status, context);
    return { FileSystemId, Status };
  },

  update: async ({ FileSystemId }, _patch, params, _state, context) =>
    changeTo(FileSystemId, params.Status, context, sendChange),

  delete: async ({ FileSystemId }, state, context) => {
    // Backups that someone else turned on meanwhile stay on.
    if (state.Status === "DISABLED") return;
    await changeTo(FileSystemId, "DISABLED", context, sendDelete);
  },
});

export type EFSBackupPolicyInstance = InstanceType<typeof EFSBackupPolicy>;

type Context = Parameters<typeof waiting>[1];

const put = (FileSystemId: string, Status: Status) =>
  efsClient().putBackupPolicy({ FileSystemId, BackupPolicy: { Status } });

const checkSettled = (
  FileSystemId: string,
  status: BackupPolicyStatus,
  context: Context,
) =>
  checkState(
    `the backup policy of the file system ${FileSystemId}`,
    status,
    { changing: CHANGING, failed: [] },
    context,
  );

/** Sets the status once, and waits until EFS has it. */
const changeTo = (
  FileSystemId: string,
  wanted: Status,
  context: Context,
  send: typeof sendChange,
) =>
  keepContext(context, async () => {
    const live = await findStatus(FileSystemId);
    // Without a policy or a file system there are no backups to turn off.
    if (live === wanted || (!live && wanted === "DISABLED")) return;
    if (live) checkSettled(FileSystemId, live, context);
    if (!context?.sent) {
      await send(FileSystemId, context, () => put(FileSystemId, wanted));
    }
    throw waiting(
      `EFS to set the backup policy of the file system ${FileSystemId} to ${wanted}`,
      context,
      { sent: true },
    );
  });

/** Returns undefined if there is no policy, or no file system. */
async function findStatus(
  FileSystemId: string,
): Promise<BackupPolicyStatus | undefined> {
  const efs = efsClient();
  try {
    const { BackupPolicy } = await efs.describeBackupPolicy({ FileSystemId });
    return BackupPolicy?.Status;
  } catch (error) {
    const known = matchError(error, efs.describeBackupPolicy);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}
