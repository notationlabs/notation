import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const NetworkSecurityManager = (
  await optionalPackage(
    "network-security-manager",
    () => import("@notation/blueprints-aws-network-security-manager"),
  )
).NetworkSecurityManager;

export const networkSecurityManagerClient = checked(
  "network-security-manager",
  () => new NetworkSecurityManager(options()),
);
