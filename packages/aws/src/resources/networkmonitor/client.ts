import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const NetworkMonitor = (
  await optionalPackage(
    "networkmonitor",
    () => import("@notation/blueprints-aws-networkmonitor"),
  )
).NetworkMonitor;

export const networkMonitorClient = checked(
  "networkmonitor",
  () => new NetworkMonitor(options()),
);
