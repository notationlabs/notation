/** @module-tag cost */
import { NeptuneDBCluster } from "src/resources/neptune";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./neptune-db-cluster.example";

describeE2e("NeptuneDBCluster", () => {
  testLifecycle(NeptuneDBCluster, runPrefix, example);
});
