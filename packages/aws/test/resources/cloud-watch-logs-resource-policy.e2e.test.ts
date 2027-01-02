import { CloudWatchLogsResourcePolicy } from "src/resources/cloudwatch-logs";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cloud-watch-logs-resource-policy.example";

describeE2e("CloudWatchLogsResourcePolicy", () => {
  testLifecycle(CloudWatchLogsResourcePolicy, runPrefix, example);
});
