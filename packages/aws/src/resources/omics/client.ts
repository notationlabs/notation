import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Omics = (
  await optionalPackage("omics", () => import("@notation/blueprints-aws-omics"))
).Omics;

export const omicsClient = checked("omics", () => new Omics(options()));
