---
"@notation/aws": patch
---

`LambdaLogGroup` acts on each error of its CloudWatch Logs calls as the log group blueprint describes it. A call that CloudWatch Logs throttles, or answers with `OperationAbortedException` or `ServiceUnavailableException`, is tried again by deploy, after the SDK's own retries.

`LambdaLogGroup` accepts as `retentionInDays` only the values that CloudWatch Logs accepts, such as 1, 7, 30 or 365, and refuses any other number when it is declared. `retentionInDays` is now optional: without it, the log group's events never expire, and a deploy that removes it deletes the log group's retention policy. A log group whose events never expire is read without a retention, in place of a retention of 0.
