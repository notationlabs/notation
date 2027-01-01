import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const WAFV2 = (
  await optionalPackage("wafv2", () => import("@notation/blueprints-aws-wafv2"))
).WAFV2;

export const wafv2Client = checked("wafv2", () => new WAFV2(options()));
