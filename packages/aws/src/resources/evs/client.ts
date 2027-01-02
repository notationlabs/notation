import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const EVS = (
  await optionalPackage("evs", () => import("@notation/blueprints-aws-evs"))
).EVS;

export const evsClient = checked("evs", () => new EVS(options()));
