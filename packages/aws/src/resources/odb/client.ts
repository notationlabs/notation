import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Odb = (
  await optionalPackage("odb", () => import("@notation/blueprints-aws-odb"))
).Odb;

export const odbClient = checked("odb", () => new Odb(options()));
