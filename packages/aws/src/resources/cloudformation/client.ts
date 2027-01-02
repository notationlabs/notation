import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CloudFormation = (
  await optionalPackage(
    "cloudformation",
    () => import("@notation/blueprints-aws-cloudformation"),
  )
).CloudFormation;

export const cloudFormationClient = checked(
  "cloudformation",
  () => new CloudFormation(options()),
);
