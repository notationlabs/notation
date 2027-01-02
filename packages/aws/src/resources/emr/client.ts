import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const EMR = (
  await optionalPackage("emr", () => import("@notation/blueprints-aws-emr"))
).EMR;

export const emrClient = checked("emr", () => new EMR(options()));
