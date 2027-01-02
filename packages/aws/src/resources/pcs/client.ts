import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const PCS = (
  await optionalPackage("pcs", () => import("@notation/blueprints-aws-pcs"))
).PCS;

export const pcsClient = checked("pcs", () => new PCS(options()));
