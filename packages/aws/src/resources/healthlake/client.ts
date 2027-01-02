import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const HealthLake = (
  await optionalPackage(
    "healthlake",
    () => import("@notation/blueprints-aws-healthlake"),
  )
).HealthLake;

export const healthLakeClient = checked(
  "healthlake",
  () => new HealthLake(options()),
);
