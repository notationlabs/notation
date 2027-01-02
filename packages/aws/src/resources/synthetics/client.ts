import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CloudWatchSynthetics = (
  await optionalPackage(
    "synthetics",
    () => import("@notation/blueprints-aws-synthetics"),
  )
).CloudWatchSynthetics;

export const cloudWatchSyntheticsClient = checked(
  "synthetics",
  () => new CloudWatchSynthetics(options()),
);
