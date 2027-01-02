/** @module-tag cost */
import { NeptuneDBInstance } from "src/resources/neptune";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./neptune-db-instance.example";

describeE2e("NeptuneDBInstance", () => {
  testLifecycle(NeptuneDBInstance, runPrefix, example);
});
