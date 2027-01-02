/** @module-tag cost */
import { ElastiCacheCacheCluster } from "src/resources/elasticache";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./elasti-cache-cache-cluster.example";

describeE2e("ElastiCacheCacheCluster", () => {
  testLifecycle(ElastiCacheCacheCluster, runPrefix, example);
});
