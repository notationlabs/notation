import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const RedshiftServerless = (
  await optionalPackage(
    "redshift-serverless",
    () => import("@notation/blueprints-aws-redshift-serverless"),
  )
).RedshiftServerless;

export const redshiftServerlessClient = checked(
  "redshift-serverless",
  () => new RedshiftServerless(options()),
);
