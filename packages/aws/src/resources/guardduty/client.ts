import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const GuardDuty = (
  await optionalPackage(
    "guardduty",
    () => import("@notation/blueprints-aws-guardduty"),
  )
).GuardDuty;

export const guardDutyClient = checked(
  "guardduty",
  () => new GuardDuty(options()),
);
