import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CloudWatch = (
  await optionalPackage(
    "cloudwatch",
    () => import("@notation/blueprints-aws-cloudwatch"),
  )
).CloudWatch;

export const cloudWatchClient = checked(
  "cloudwatch",
  () => new CloudWatch(options()),
);
