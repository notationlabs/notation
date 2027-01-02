import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const DeviceFarm = (
  await optionalPackage(
    "device-farm",
    () => import("@notation/blueprints-aws-device-farm"),
  )
).DeviceFarm;

export const deviceFarmClient = checked(
  "device-farm",
  () => new DeviceFarm(options()),
);
