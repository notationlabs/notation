/** @module-tag cost */

import { MemoryDBCluster } from "src/resources/memorydb/memory-db-cluster";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./memory-db-cluster.example";

describeE2e("MemoryDBCluster", () => {
  testLifecycle(MemoryDBCluster, runPrefix, example);
});
