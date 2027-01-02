import { CloudWatchLogsDeliverySource } from "src/resources/cloudwatch-logs";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cloud-watch-logs-delivery-source.example";

describeE2e("CloudWatchLogsDeliverySource", () => {
  testLifecycle(CloudWatchLogsDeliverySource, runPrefix, example);
});
