---
"@notation/aws": patch
"@notation/resource": minor
---

The role of a `lambda()` or `$lambda` no longer grants `logs:CreateLogGroup`. When the role granted it, through the managed policy `AWSLambdaBasicExecutionRole`, the function's log group was sometimes created again a few seconds after destroy deleted it. The managed policy is no longer attached. The role's inline policy, `<id>-role-policy`, grants `logs:CreateLogStream` and `logs:PutLogEvents` on the function's log group. `LambdaGroup` has a `logGroup` property, and its `policy` is always deployed.

Deploy creates a function's log group and the inline policy before the function, and destroy deletes the function before them, so the function can't run before the role is allowed to write to the log group. Deploy generates the name of a new log group, such as `/aws/lambda/<app>--<stage>--<id>-log-group-1a2b3c4d`, and sets the function's `LoggingConfig.LogGroup` to it. A log group that a deployment already has keeps its name and its logs.

A `physicalName` rule takes a `prefix`, which starts each name that deploy generates.
