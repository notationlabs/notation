import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Notifications = (
  await optionalPackage(
    "notifications",
    () => import("@notation/blueprints-aws-notifications"),
  )
).Notifications;

export const notificationsClient = checked(
  "notifications",
  () => new Notifications(options()),
);
