import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CustomerProfiles = (
  await optionalPackage(
    "customer-profiles",
    () => import("@notation/blueprints-aws-customer-profiles"),
  )
).CustomerProfiles;

export const customerProfilesClient = checked(
  "customer-profiles",
  () => new CustomerProfiles(options()),
);
