import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const DAX = (
  await optionalPackage("dax", () => import("@notation/blueprints-aws-dax"))
).DAX;

export const daxClient = checked("dax", () => new DAX(options()));
