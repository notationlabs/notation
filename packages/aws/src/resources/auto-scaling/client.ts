import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AutoScaling = (
  await optionalPackage(
    "auto-scaling",
    () => import("@notation/blueprints-aws-auto-scaling"),
  )
).AutoScaling;

export const autoScalingClient = checked(
  "auto-scaling",
  () => new AutoScaling(options()),
);
