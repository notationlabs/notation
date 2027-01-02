import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AWSConfig = (
  await optionalPackage(
    "config-service",
    () => import("@notation/blueprints-aws-config-service"),
  )
).AWSConfig;

export const awsConfigClient = checked(
  "config-service",
  () => new AWSConfig(options()),
);
