import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const NotificationsContacts = (
  await optionalPackage(
    "notificationscontacts",
    () => import("@notation/blueprints-aws-notificationscontacts"),
  )
).NotificationsContacts;

export const notificationsContactsClient = checked(
  "notificationscontacts",
  () => new NotificationsContacts(options()),
);
