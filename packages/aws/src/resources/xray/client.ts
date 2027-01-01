import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const XRay = (
  await optionalPackage("xray", () => import("@notation/blueprints-aws-xray"))
).XRay;

export const xRayClient = checked("xray", () => new XRay(options()));
