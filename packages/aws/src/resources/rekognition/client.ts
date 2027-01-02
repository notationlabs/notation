import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Rekognition = (
  await optionalPackage(
    "rekognition",
    () => import("@notation/blueprints-aws-rekognition"),
  )
).Rekognition;

export const rekognitionClient = checked(
  "rekognition",
  () => new Rekognition(options()),
);
