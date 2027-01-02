import { BatchJobQueue } from "src/resources/batch";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./batch-job-queue.example";

describeE2e("BatchJobQueue", () => {
  testLifecycle(BatchJobQueue, runPrefix, example);
});
