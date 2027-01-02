import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const BillingConductor = (
  await optionalPackage(
    "billingconductor",
    () => import("@notation/blueprints-aws-billingconductor"),
  )
).BillingConductor;

export const billingConductorClient = checked(
  "billingconductor",
  () => new BillingConductor(options()),
);
