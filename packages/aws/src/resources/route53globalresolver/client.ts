import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Route53GlobalResolver = (
  await optionalPackage(
    "route53globalresolver",
    () => import("@notation/blueprints-aws-route53globalresolver"),
  )
).Route53GlobalResolver;

export const route53GlobalResolverClient = checked(
  "route53globalresolver",
  () => new Route53GlobalResolver(options()),
);
