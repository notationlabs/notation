---
"@notation/aws": patch
---

The role of a `lambda()` or `$lambda` no longer grants `logs:CreateLogGroup`. When the role granted it, through the managed policy `AWSLambdaBasicExecutionRole`, the function's log group was sometimes created again a few seconds after destroy deleted it. The managed policy is no longer attached. The role's inline policy, `<id>-role-policy`, grants `logs:CreateLogStream` and `logs:PutLogEvents` on the function's log group. `LambdaGroup` has a `logGroup` property, and its `policy` is always deployed.
