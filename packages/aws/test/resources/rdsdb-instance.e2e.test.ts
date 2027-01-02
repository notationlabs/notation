/** @module-tag cost */
import { RDSDBInstance } from "src/resources/rds";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./rdsdb-instance.example";

describeE2e("RDSDBInstance", () => {
  testLifecycle(RDSDBInstance, runPrefix, example);
});
