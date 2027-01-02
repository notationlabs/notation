import { CloudWatchMetricAlarm } from "src/resources/cloudwatch/cloud-watch-metric-alarm";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cloud-watch-metric-alarm.example";

describeE2e("CloudWatchMetricAlarm", () => {
  testLifecycle(CloudWatchMetricAlarm, runPrefix, example);
});
