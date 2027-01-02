import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const MediaConvert = (
  await optionalPackage(
    "mediaconvert",
    () => import("@notation/blueprints-aws-mediaconvert"),
  )
).MediaConvert;

export const mediaConvertClient = checked(
  "mediaconvert",
  () => new MediaConvert(options()),
);
