import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const FirewallManager = (
  await optionalPackage("fms", () => import("@notation/blueprints-aws-fms"))
).FirewallManager;

export const firewallManagerClient = checked(
  "fms",
  () => new FirewallManager(options()),
);
