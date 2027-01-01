import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Glue = (
  await optionalPackage("glue", () => import("@notation/blueprints-aws-glue"))
).Glue;

export const glueClient = checked("glue", () => new Glue(options()));
