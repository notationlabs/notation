import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const OSIS = (
  await optionalPackage("osis", () => import("@notation/blueprints-aws-osis"))
).OSIS;

export const osisClient = checked("osis", () => new OSIS(options()));
