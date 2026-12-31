---
"@notation/aws": patch
---

Bring `LambdaLogGroup` up to date with its blueprint:

- Deploy no longer plans the same retention update each time when an account-level retention policy overrides the log group's retention.
- A log group with `tags: {}` can be created. AWS refused the empty map.
- A `kmsKeyId` that isn't an ARN, and tags that CloudWatch Logs refuses, now fail before deploy calls AWS.
