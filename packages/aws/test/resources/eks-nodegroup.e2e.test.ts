/** @module-tag cost */
import { EKSNodegroup } from "src/resources/eks";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./eks-nodegroup.example";

describeE2e("EKSNodegroup", () => {
  testLifecycle(EKSNodegroup, runPrefix, example);
});
