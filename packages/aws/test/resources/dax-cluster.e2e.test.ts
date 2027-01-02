/** @module-tag cost */
import { DAXCluster } from "src/resources/dax";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./dax-cluster.example";

describeE2e("DAXCluster", () => {
  testLifecycle(DAXCluster, runPrefix, example);
});
