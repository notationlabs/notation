/** @module-tag cost */
import { ElastiCacheUser } from "src/resources/elasticache";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./elasti-cache-user.example";

describeE2e("ElastiCacheUser", () => {
  testLifecycle(ElastiCacheUser, runPrefix, example);
});
