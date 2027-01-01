import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CloudFront = (
  await optionalPackage(
    "cloudfront",
    () => import("@notation/blueprints-aws-cloudfront"),
  )
).CloudFront;

export const cloudFrontClient = checked(
  "cloudfront",
  () => new CloudFront(options()),
);
