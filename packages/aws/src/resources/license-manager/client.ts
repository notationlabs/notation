import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const LicenseManager = (
  await optionalPackage(
    "license-manager",
    () => import("@notation/blueprints-aws-license-manager"),
  )
).LicenseManager;

export const licenseManagerClient = checked(
  "license-manager",
  () => new LicenseManager(options()),
);
