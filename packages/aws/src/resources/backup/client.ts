import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Backup = (
  await optionalPackage(
    "backup",
    () => import("@notation/blueprints-aws-backup"),
  )
).Backup;

export const backupClient = checked("backup", () => new Backup(options()));
