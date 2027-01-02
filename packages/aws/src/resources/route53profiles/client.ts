import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Route53Profiles = (
  await optionalPackage(
    "route53profiles",
    () => import("@notation/blueprints-aws-route53profiles"),
  )
).Route53Profiles;

export const route53ProfilesClient = checked(
  "route53profiles",
  () => new Route53Profiles(options()),
);
