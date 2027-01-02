import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AMP = (
  await optionalPackage("amp", () => import("@notation/blueprints-aws-amp"))
).AMP;

export const ampClient = checked("amp", () => new AMP(options()));
