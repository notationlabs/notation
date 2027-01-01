import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const QuickSight = (
  await optionalPackage(
    "quicksight",
    () => import("@notation/blueprints-aws-quicksight"),
  )
).QuickSight;

export const quickSightClient = checked(
  "quicksight",
  () => new QuickSight(options()),
);
