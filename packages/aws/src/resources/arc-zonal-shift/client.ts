import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ARCZonalShift = (
  await optionalPackage(
    "arc-zonal-shift",
    () => import("@notation/blueprints-aws-arc-zonal-shift"),
  )
).ARCZonalShift;

export const arcZonalShiftClient = checked(
  "arc-zonal-shift",
  () => new ARCZonalShift(options()),
);
