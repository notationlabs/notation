import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ApplicationAutoScaling = (
  await optionalPackage(
    "application-auto-scaling",
    () => import("@notation/blueprints-aws-application-auto-scaling"),
  )
).ApplicationAutoScaling;

export const applicationAutoScalingClient = checked(
  "application-auto-scaling",
  () => new ApplicationAutoScaling(options()),
);
