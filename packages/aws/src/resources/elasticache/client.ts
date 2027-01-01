import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ElastiCache = (
  await optionalPackage(
    "elasticache",
    () => import("@notation/blueprints-aws-elasticache"),
  )
).ElastiCache;

export const elastiCacheClient = checked(
  "elasticache",
  () => new ElastiCache(options()),
);
