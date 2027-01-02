/** @module-tag cost */
import { ElastiCacheReplicationGroup } from "src/resources/elasticache";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./elasti-cache-replication-group.example";

describeE2e("ElastiCacheReplicationGroup", () => {
  testLifecycle(ElastiCacheReplicationGroup, runPrefix, example);
});
