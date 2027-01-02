import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ControlTower = (
  await optionalPackage(
    "controltower",
    () => import("@notation/blueprints-aws-controltower"),
  )
).ControlTower;

export const controlTowerClient = checked(
  "controltower",
  () => new ControlTower(options()),
);
