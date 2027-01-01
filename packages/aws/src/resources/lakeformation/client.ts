import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const LakeFormation = (
  await optionalPackage(
    "lakeformation",
    () => import("@notation/blueprints-aws-lakeformation"),
  )
).LakeFormation;

export const lakeFormationClient = checked(
  "lakeformation",
  () => new LakeFormation(options()),
);
