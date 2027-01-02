import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Shield = (
  await optionalPackage(
    "shield",
    () => import("@notation/blueprints-aws-shield"),
  )
).Shield;

export const shieldClient = checked("shield", () => new Shield(options()));
