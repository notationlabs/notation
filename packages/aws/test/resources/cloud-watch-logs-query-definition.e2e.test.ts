import { CloudWatchLogsQueryDefinition } from "src/resources/cloudwatch-logs";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cloud-watch-logs-query-definition.example";

describeE2e("CloudWatchLogsQueryDefinition", () => {
  testLifecycle(CloudWatchLogsQueryDefinition, runPrefix, example);
});
