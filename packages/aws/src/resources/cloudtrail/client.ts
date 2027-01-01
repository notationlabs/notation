import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CloudTrail = (
  await optionalPackage(
    "cloudtrail",
    () => import("@notation/blueprints-aws-cloudtrail"),
  )
).CloudTrail;

export const cloudTrailClient = checked(
  "cloudtrail",
  () => new CloudTrail(options()),
);
