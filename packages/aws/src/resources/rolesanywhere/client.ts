import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const RolesAnywhere = (
  await optionalPackage(
    "rolesanywhere",
    () => import("@notation/blueprints-aws-rolesanywhere"),
  )
).RolesAnywhere;

export const rolesAnywhereClient = checked(
  "rolesanywhere",
  () => new RolesAnywhere(options()),
);
