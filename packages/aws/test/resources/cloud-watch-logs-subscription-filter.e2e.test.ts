import { rmSync } from "node:fs";
import { afterAll } from "vitest";
import { CloudWatchLogsSubscriptionFilter } from "src/resources/cloudwatch-logs/cloud-watch-logs-subscription-filter";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import {
  directory,
  example,
} from "./cloud-watch-logs-subscription-filter.example";

afterAll(() => rmSync(directory, { recursive: true, force: true }));

describeE2e("CloudWatchLogsSubscriptionFilter", () => {
  testLifecycle(CloudWatchLogsSubscriptionFilter, runPrefix, example);
});
