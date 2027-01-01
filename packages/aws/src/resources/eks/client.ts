import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const EKS = (
  await optionalPackage("eks", () => import("@notation/blueprints-aws-eks"))
).EKS;

export const eksClient = checked("eks", () => new EKS(options()));
