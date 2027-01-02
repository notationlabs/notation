---
"@notation/aws": minor
---

Mark 12 resources as tested, because their live tests now pass: `CloudWatchDashboard`, `CloudWatchLogsLogStream`, `CloudWatchLogsQueryDefinition`, `CloudWatchLogsResourcePolicy`, `CloudWatchLogsDestination`, `CloudWatchLogsDeliverySource`, `CloudWatchLogsDeliveryDestination`, `CloudWatchLogsDelivery`, `TopicPermission`, `ScheduleGroup`, `StepFunctionsStateMachineVersion` and `StepFunctionsStateMachineAlias`. The pages of the services say what the tests cover.

Deploy can now replace a `CloudWatchDashboard` or a `CloudWatchLogsQueryDefinition`. It still refuses to replace the other ten, because that would delete data, take access away or stop logs.

The tests found these problems, which are fixed:

- Each deploy updated a `CloudWatchLogsDeliverySource`, `CloudWatchLogsDeliveryDestination` or `CloudWatchLogsDelivery` that has tags, and never removed an old tag.
- Plan showed a new `ResourceArn` or `LogType` of a delivery source, and a new `OutputFormat` or `DeliveryDestinationType` of a delivery destination, as an update, which AWS then refused. Plan now refuses the change and says what to do instead.
- Deploy failed if the role of a `CloudWatchLogsDestination` was new. It now waits until the role works.

`Tags` of a delivery source and a delivery destination is now optional.
