import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const NetworkManager = (
  await optionalPackage(
    "networkmanager",
    () => import("@notation/blueprints-aws-networkmanager"),
  )
).NetworkManager;

export const networkManagerClient = checked(
  "networkmanager",
  () => new NetworkManager(options()),
);
