import { CloudWatchDashboard } from "src/resources/cloudwatch";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cloud-watch-dashboard.example";

describeE2e("CloudWatchDashboard", () => {
  testLifecycle(CloudWatchDashboard, runPrefix, example);
});
