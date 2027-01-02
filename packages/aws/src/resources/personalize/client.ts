import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Personalize = (
  await optionalPackage(
    "personalize",
    () => import("@notation/blueprints-aws-personalize"),
  )
).Personalize;

export const personalizeClient = checked(
  "personalize",
  () => new Personalize(options()),
);
