import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const SecurityLake = (
  await optionalPackage(
    "securitylake",
    () => import("@notation/blueprints-aws-securitylake"),
  )
).SecurityLake;

export const securityLakeClient = checked(
  "securitylake",
  () => new SecurityLake(options()),
);
