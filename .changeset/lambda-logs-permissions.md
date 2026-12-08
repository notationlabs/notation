---
"@notation/aws": patch
---

The role of a `lambda()` or `$lambda` can write to the function's log group, but no longer create log groups. Lambda delivers an invocation's logs some seconds after the invocation returns, even after the function is deleted, and a role that could create log groups created the log group again after destroy had deleted it. The role no longer has the managed policy `AWSLambdaBasicExecutionRole`: its inline policy, `<id>-role-policy`, allows `logs:CreateLogStream` and `logs:PutLogEvents` on the log group. The first deploy after an upgrade detaches the managed policy and adds the inline policy. `LambdaGroup` now has a `logGroup` property, and its `policy` is always deployed.
