import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Route53RecoveryReadiness = (
  await optionalPackage(
    "route53-recovery-readiness",
    () => import("@notation/blueprints-aws-route53-recovery-readiness"),
  )
).Route53RecoveryReadiness;

export const route53RecoveryReadinessClient = checked(
  "route53-recovery-readiness",
  () => new Route53RecoveryReadiness(options()),
);
