import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Route53ApplicationRecoveryController = (
  await optionalPackage(
    "route53-recovery-control-config",
    () => import("@notation/blueprints-aws-route53-recovery-control-config"),
  )
).Route53ApplicationRecoveryController;

export const route53ApplicationRecoveryControllerClient = checked(
  "route53-recovery-control-config",
  () => new Route53ApplicationRecoveryController(options()),
);
