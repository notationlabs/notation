import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ElasticLoadBalancing = (
  await optionalPackage(
    "elastic-load-balancing",
    () => import("@notation/blueprints-aws-elastic-load-balancing"),
  )
).ElasticLoadBalancing;

export const elasticLoadBalancingClient = checked(
  "elastic-load-balancing",
  () => new ElasticLoadBalancing(options()),
);
