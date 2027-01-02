import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const RUM = (
  await optionalPackage("rum", () => import("@notation/blueprints-aws-rum"))
).RUM;

export const rumClient = checked("rum", () => new RUM(options()));
