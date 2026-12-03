---
"@notation/aws": patch
---

`LambdaLogGroup` acts on each error of its CloudWatch Logs calls as the log group blueprint describes it. A call that CloudWatch Logs throttles, or answers with `OperationAbortedException` or `ServiceUnavailableException`, is tried again by deploy, after the SDK's own retries.
