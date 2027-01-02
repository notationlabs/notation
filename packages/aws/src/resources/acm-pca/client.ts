import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ACMPCA = (
  await optionalPackage(
    "acm-pca",
    () => import("@notation/blueprints-aws-acm-pca"),
  )
).ACMPCA;

export const acmpcaClient = checked("acm-pca", () => new ACMPCA(options()));
