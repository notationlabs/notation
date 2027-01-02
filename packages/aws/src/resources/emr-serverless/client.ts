import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const EMRServerless = (
  await optionalPackage(
    "emr-serverless",
    () => import("@notation/blueprints-aws-emr-serverless"),
  )
).EMRServerless;

export const emrServerlessClient = checked(
  "emr-serverless",
  () => new EMRServerless(options()),
);
