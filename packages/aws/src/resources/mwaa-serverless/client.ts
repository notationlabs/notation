import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const MWAAServerless = (
  await optionalPackage(
    "mwaa-serverless",
    () => import("@notation/blueprints-aws-mwaa-serverless"),
  )
).MWAAServerless;

export const mwaaServerlessClient = checked(
  "mwaa-serverless",
  () => new MWAAServerless(options()),
);
