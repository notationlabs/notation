---
"@notation/aws": minor
---

`LambdaLogGroup` calls CloudWatch Logs through the `CloudWatchLogs` client of `@notation/blueprints-aws-cloudwatch-logs`, and acts on each error of its calls as the log group blueprint describes it. A call that CloudWatch Logs throttles, or answers with `OperationAbortedException` or `ServiceUnavailableException`, is tried again by deploy, after the SDK's own retries. `@notation/aws` no longer depends on `@aws-sdk/client-cloudwatch-logs`.

An error of a CloudWatch Logs call has AWS's message. Deploy prints the service, the command, the status and AWS's error code below it, such as `AWS cloudwatch-logs DeleteLogGroupCommand (status 400, code InvalidParameterException)`.

`LambdaLogGroup` accepts as `retentionInDays` only the values that CloudWatch Logs accepts, such as 1, 7, 30 or 365, and refuses any other number when it is declared. Its type is now the union of those values in place of `number`, so code that passes a value typed as `number` no longer compiles, which makes this a minor release. `retentionInDays` is optional, and also accepts `null`: without a value, the log group's events never expire. A log group whose events never expire is read with a `retentionInDays` of `null`, in place of 0. Deploy compares it with the config, so it puts back a retention that was removed outside Notation, and deletes the retention policy of a log group whose config sets none.

When a log group in AWS has a retention that the blueprint doesn't list, such as a value that AWS added after the blueprint, deploy warns that the read of the log group returned an invalid `retentionInDays`, and sets the retention to the configured value.
