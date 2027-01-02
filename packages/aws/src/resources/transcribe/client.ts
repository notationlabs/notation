import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Transcribe = (
  await optionalPackage(
    "transcribe",
    () => import("@notation/blueprints-aws-transcribe"),
  )
).Transcribe;

export const transcribeClient = checked(
  "transcribe",
  () => new Transcribe(options()),
);
