import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ElementalMediaPackageVOD = (
  await optionalPackage(
    "mediapackage-vod",
    () => import("@notation/blueprints-aws-mediapackage-vod"),
  )
).ElementalMediaPackageVOD;

export const elementalMediaPackageVODClient = checked(
  "mediapackage-vod",
  () => new ElementalMediaPackageVOD(options()),
);
