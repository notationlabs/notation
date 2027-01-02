import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Comprehend = (
  await optionalPackage(
    "comprehend",
    () => import("@notation/blueprints-aws-comprehend"),
  )
).Comprehend;

export const comprehendClient = checked(
  "comprehend",
  () => new Comprehend(options()),
);
