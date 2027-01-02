import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Kendra = (
  await optionalPackage(
    "kendra",
    () => import("@notation/blueprints-aws-kendra"),
  )
).Kendra;

export const kendraClient = checked("kendra", () => new Kendra(options()));
