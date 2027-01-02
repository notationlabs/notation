import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const MailManager = (
  await optionalPackage(
    "mailmanager",
    () => import("@notation/blueprints-aws-mailmanager"),
  )
).MailManager;

export const mailManagerClient = checked(
  "mailmanager",
  () => new MailManager(options()),
);
