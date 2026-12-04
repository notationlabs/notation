---
"@notation/aws": patch
---

`LambdaLogGroup` acts on each error of its CloudWatch Logs calls as the log group blueprint describes it. A call that CloudWatch Logs throttles, or answers with `OperationAbortedException` or `ServiceUnavailableException`, is tried again by deploy, after the SDK's own retries.

`LambdaLogGroup` accepts as `retentionInDays` only the values that CloudWatch Logs accepts, such as 1, 7, 30 or 365, and refuses any other number when it is declared. `retentionInDays` is now optional: without it, the log group's events never expire, and a deploy that removes it deletes the log group's retention policy. A log group whose events never expire is read without a retention, in place of a retention of 0.

When a log group in AWS has a retention that the blueprint doesn't list, such as a value that AWS added after the blueprint, the read of the log group fails, and the deploy fails without changing the log group. The error says `The read of <id> (aws/lambda/LambdaLogGroup) returned an invalid retentionInDays`. Set the log group's retention to a listed value, or remove it, with the AWS console, `aws logs put-retention-policy` or `aws logs delete-retention-policy`, and deploy again.
