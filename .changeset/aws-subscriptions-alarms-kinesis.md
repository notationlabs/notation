---
"@notation/aws": minor
---

Add subscriptions, alarms and Kinesis streams.

- `sns.Subscription` from `@notation/aws/resources` delivers the messages of a topic to a queue, a function, a delivery stream, a mobile app, a phone number or an email address. It doesn't support `http` and `https`, because their URL often contains a secret.
- `cloudwatchLogs.CloudWatchLogsSubscriptionFilter` from `@notation/aws/resources` sends the events of a log group to a function or a stream.
- `CloudWatchMetricAlarm` from `@notation/aws/resources/cloudwatch` watches a metric, an expression or a PromQL query. Install `@notation/blueprints-aws-cloudwatch` to use it.
- `KinesisStream` from `@notation/aws/resources/kinesis` manages a data stream. Install `@notation/blueprints-aws-kinesis` to use it. It is **Untested**, and deploy never replaces it.

Deploy refuses to create one of these resources if it already exists. None of them has a Blood version.
