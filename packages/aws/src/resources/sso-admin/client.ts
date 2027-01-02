import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const IAMIdentityCenter = (
  await optionalPackage(
    "sso-admin",
    () => import("@notation/blueprints-aws-sso-admin"),
  )
).IAMIdentityCenter;

export const iamIdentityCenterClient = checked(
  "sso-admin",
  () => new IAMIdentityCenter(options()),
);
