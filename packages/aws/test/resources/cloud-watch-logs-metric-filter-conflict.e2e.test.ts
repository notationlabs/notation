import { it } from "vitest";
import { CloudWatchLogsMetricFilter } from "src/resources/cloudwatch-logs";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cloud-watch-logs-metric-filter.example";
import { expectConflict } from "./conflict";

describeE2e("CloudWatchLogsMetricFilter with a name that is taken", () => {
  it("refuses to create it and leaves the other one unchanged", async () => {
    await expectConflict({
      prefix: runPrefix,
      first: () => new CloudWatchLogsMetricFilter("first", example(runPrefix)),
      second: ({ LogGroupName, FilterName }) =>
        new CloudWatchLogsMetricFilter("second", {
          config: {
            LogGroupName,
            FilterName,
            FilterPattern: "OTHER",
            MetricTransformations: [
              {
                metricName: "Other",
                metricNamespace: runPrefix,
                metricValue: "2",
              },
            ],
          },
        }),
    });
  });
});
