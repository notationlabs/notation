import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ElasticLoadBalancingV2 = (
  await optionalPackage(
    "elastic-load-balancing-v2",
    () => import("@notation/blueprints-aws-elastic-load-balancing-v2"),
  )
).ElasticLoadBalancingV2;

export const elasticLoadBalancingV2Client = checked(
  "elastic-load-balancing-v2",
  () => new ElasticLoadBalancingV2(options()),
);
