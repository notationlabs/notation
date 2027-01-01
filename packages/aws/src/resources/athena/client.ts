import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Athena = (
  await optionalPackage(
    "athena",
    () => import("@notation/blueprints-aws-athena"),
  )
).Athena;

export const athenaClient = checked("athena", () => new Athena(options()));
