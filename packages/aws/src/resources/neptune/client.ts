import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Neptune = (
  await optionalPackage(
    "neptune",
    () => import("@notation/blueprints-aws-neptune"),
  )
).Neptune;

export const neptuneClient = checked("neptune", () => new Neptune(options()));
