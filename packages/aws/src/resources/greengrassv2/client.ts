import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const GreengrassV2 = (
  await optionalPackage(
    "greengrassv2",
    () => import("@notation/blueprints-aws-greengrassv2"),
  )
).GreengrassV2;

export const greengrassV2Client = checked(
  "greengrassv2",
  () => new GreengrassV2(options()),
);
