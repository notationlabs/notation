import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const RecycleBin = (
  await optionalPackage("rbin", () => import("@notation/blueprints-aws-rbin"))
).RecycleBin;

export const recycleBinClient = checked(
  "rbin",
  () => new RecycleBin(options()),
);
