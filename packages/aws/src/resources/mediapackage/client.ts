import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const MediaPackage = (
  await optionalPackage(
    "mediapackage",
    () => import("@notation/blueprints-aws-mediapackage"),
  )
).MediaPackage;

export const mediaPackageClient = checked(
  "mediapackage",
  () => new MediaPackage(options()),
);
