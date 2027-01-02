import { CloudWatchLogsDeliveryDestination } from "src/resources/cloudwatch-logs";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cloud-watch-logs-delivery-destination.example";

describeE2e("CloudWatchLogsDeliveryDestination", () => {
  testLifecycle(CloudWatchLogsDeliveryDestination, runPrefix, example);
});
