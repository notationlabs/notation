import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const BackupGateway = (
  await optionalPackage(
    "backup-gateway",
    () => import("@notation/blueprints-aws-backup-gateway"),
  )
).BackupGateway;

export const backupGatewayClient = checked(
  "backup-gateway",
  () => new BackupGateway(options()),
);
