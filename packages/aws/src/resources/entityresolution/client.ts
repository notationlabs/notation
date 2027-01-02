import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const EntityResolution = (
  await optionalPackage(
    "entityresolution",
    () => import("@notation/blueprints-aws-entityresolution"),
  )
).EntityResolution;

export const entityResolutionClient = checked(
  "entityresolution",
  () => new EntityResolution(options()),
);
