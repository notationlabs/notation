import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const FSx = (
  await optionalPackage("fsx", () => import("@notation/blueprints-aws-fsx"))
).FSx;

export const fSxClient = checked("fsx", () => new FSx(options()));
