---
"@notation/aws": patch
---

The role of a `lambda()` or `$lambda` can write to the function's log group, but no longer create log groups. With the managed policy `AWSLambdaBasicExecutionRole`, which allows `logs:CreateLogGroup`, the log group could be created again some seconds after destroy deleted it. The managed policy is no longer declared: the role's inline policy, `<id>-role-policy`, allows `logs:CreateLogStream` and `logs:PutLogEvents` on the log group. `LambdaGroup` now has a `logGroup` property, and its `policy` is always deployed.
