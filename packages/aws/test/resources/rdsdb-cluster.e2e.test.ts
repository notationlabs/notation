/** @module-tag cost */
import { RDSDBCluster } from "src/resources/rds";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./rdsdb-cluster.example";

describeE2e("RDSDBCluster", () => {
  testLifecycle(RDSDBCluster, runPrefix, example);
});
