import { BatchComputeEnvironment } from "src/resources/batch";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./batch-compute-environment.example";

describeE2e("BatchComputeEnvironment", () => {
  testLifecycle(BatchComputeEnvironment, runPrefix, example);
});
