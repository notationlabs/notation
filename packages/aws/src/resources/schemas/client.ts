import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Schemas = (
  await optionalPackage(
    "schemas",
    () => import("@notation/blueprints-aws-schemas"),
  )
).Schemas;

export const schemasClient = checked("schemas", () => new Schemas(options()));
