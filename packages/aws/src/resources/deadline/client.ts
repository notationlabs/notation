import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const DeadlineCloud = (
  await optionalPackage(
    "deadline",
    () => import("@notation/blueprints-aws-deadline"),
  )
).DeadlineCloud;

export const deadlineCloudClient = checked(
  "deadline",
  () => new DeadlineCloud(options()),
);
