import { CloudWatchLogsDestination } from "src/resources/cloudwatch-logs";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cloud-watch-logs-destination.example";

describeE2e("CloudWatchLogsDestination", () => {
  testLifecycle(CloudWatchLogsDestination, runPrefix, example);
});
