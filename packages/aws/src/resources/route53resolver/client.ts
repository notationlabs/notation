import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Route53Resolver = (
  await optionalPackage(
    "route53resolver",
    () => import("@notation/blueprints-aws-route53resolver"),
  )
).Route53Resolver;

export const route53ResolverClient = checked(
  "route53resolver",
  () => new Route53Resolver(options()),
);
