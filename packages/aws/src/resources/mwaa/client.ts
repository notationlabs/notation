import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const MWAA = (
  await optionalPackage("mwaa", () => import("@notation/blueprints-aws-mwaa"))
).MWAA;

export const mwaaClient = checked("mwaa", () => new MWAA(options()));
