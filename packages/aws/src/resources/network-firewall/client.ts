import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const NetworkFirewall = (
  await optionalPackage(
    "network-firewall",
    () => import("@notation/blueprints-aws-network-firewall"),
  )
).NetworkFirewall;

export const networkFirewallClient = checked(
  "network-firewall",
  () => new NetworkFirewall(options()),
);
