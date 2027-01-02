import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const VerifiedPermissions = (
  await optionalPackage(
    "verifiedpermissions",
    () => import("@notation/blueprints-aws-verifiedpermissions"),
  )
).VerifiedPermissions;

export const verifiedPermissionsClient = checked(
  "verifiedpermissions",
  () => new VerifiedPermissions(options()),
);
