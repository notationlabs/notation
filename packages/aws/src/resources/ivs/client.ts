import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Ivs = (
  await optionalPackage("ivs", () => import("@notation/blueprints-aws-ivs"))
).Ivs;

export const ivsClient = checked("ivs", () => new Ivs(options()));
