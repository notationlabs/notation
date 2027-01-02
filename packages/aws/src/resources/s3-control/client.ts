import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const S3Control = (
  await optionalPackage(
    "s3-control",
    () => import("@notation/blueprints-aws-s3-control"),
  )
).S3Control;

export const s3ControlClient = checked(
  "s3-control",
  () => new S3Control(options()),
);

/**
 * S3 takes the requests for a Multi-Region Access Point only in this region,
 * wherever its buckets are.
 */
export const s3ControlGlobalClient = checked(
  "s3-control",
  () => new S3Control({ ...options(), region: "us-west-2" }),
);
