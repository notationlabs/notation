import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CloudHSMV2 = (
  await optionalPackage(
    "cloudhsm-v2",
    () => import("@notation/blueprints-aws-cloudhsm-v2"),
  )
).CloudHSMV2;

export const cloudHSMV2Client = checked(
  "cloudhsm-v2",
  () => new CloudHSMV2(options()),
);
