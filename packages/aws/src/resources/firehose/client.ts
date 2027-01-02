import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AmazonDataFirehose = (
  await optionalPackage(
    "firehose",
    () => import("@notation/blueprints-aws-firehose"),
  )
).AmazonDataFirehose;

export const amazonDataFirehoseClient = checked(
  "firehose",
  () => new AmazonDataFirehose(options()),
);
