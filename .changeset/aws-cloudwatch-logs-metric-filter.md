---
"@notation/aws": minor
---

Add `cloudwatchLogs.CloudWatchLogsMetricFilter` to `@notation/aws/resources`. It publishes a CloudWatch metric from the events of a log group that match a pattern. Deploy refuses to create a filter whose name is taken in the log group. The resource has no Blood version.
