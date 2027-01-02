import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AutoScalingPlans = (
  await optionalPackage(
    "auto-scaling-plans",
    () => import("@notation/blueprints-aws-auto-scaling-plans"),
  )
).AutoScalingPlans;

export const autoScalingPlansClient = checked(
  "auto-scaling-plans",
  () => new AutoScalingPlans(options()),
);
