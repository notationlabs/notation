/** @module-tag cost */
import { ElastiCacheUserGroup } from "src/resources/elasticache";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./elasti-cache-user-group.example";

describeE2e("ElastiCacheUserGroup", () => {
  testLifecycle(ElastiCacheUserGroup, runPrefix, example);
});
