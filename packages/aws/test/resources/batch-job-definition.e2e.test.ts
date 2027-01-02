import { BatchJobDefinition } from "src/resources/batch";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./batch-job-definition.example";

describeE2e("BatchJobDefinition", () => {
  testLifecycle(BatchJobDefinition, runPrefix, example);
});
