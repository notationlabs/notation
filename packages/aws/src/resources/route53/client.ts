import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AmazonRoute53 = (
  await optionalPackage(
    "route53",
    () => import("@notation/blueprints-aws-route53"),
  )
).AmazonRoute53;

export const amazonRoute53Client = checked(
  "route53",
  () => new AmazonRoute53(options()),
);
