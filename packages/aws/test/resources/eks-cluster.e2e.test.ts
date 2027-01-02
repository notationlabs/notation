/** @module-tag cost */
import { EKSCluster } from "src/resources/eks";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./eks-cluster.example";

describeE2e("EKSCluster", () => {
  testLifecycle(EKSCluster, runPrefix, example);
});
