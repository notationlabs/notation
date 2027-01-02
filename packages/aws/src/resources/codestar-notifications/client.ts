import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CodestarNotifications = (
  await optionalPackage(
    "codestar-notifications",
    () => import("@notation/blueprints-aws-codestar-notifications"),
  )
).CodestarNotifications;

export const codestarNotificationsClient = checked(
  "codestar-notifications",
  () => new CodestarNotifications(options()),
);
