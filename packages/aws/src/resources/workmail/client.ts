import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const WorkMail = (
  await optionalPackage(
    "workmail",
    () => import("@notation/blueprints-aws-workmail"),
  )
).WorkMail;

export const workMailClient = checked(
  "workmail",
  () => new WorkMail(options()),
);
