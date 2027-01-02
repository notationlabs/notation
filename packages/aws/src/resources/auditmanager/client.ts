import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AuditManager = (
  await optionalPackage(
    "auditmanager",
    () => import("@notation/blueprints-aws-auditmanager"),
  )
).AuditManager;

export const auditManagerClient = checked(
  "auditmanager",
  () => new AuditManager(options()),
);
