import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const SES = (
  await optionalPackage("ses", () => import("@notation/blueprints-aws-ses"))
).SES;

export const sesClient = checked("ses", () => new SES(options()));
