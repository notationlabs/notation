import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ElementalMediaPackageV2 = (
  await optionalPackage(
    "mediapackagev2",
    () => import("@notation/blueprints-aws-mediapackagev2"),
  )
).ElementalMediaPackageV2;

export const elementalMediaPackageV2Client = checked(
  "mediapackagev2",
  () => new ElementalMediaPackageV2(options()),
);
