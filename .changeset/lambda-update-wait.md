---
"@notation/aws": patch
---

A deploy that updates a Lambda function waits until Lambda has finished the update. While an update is in progress, invocations run the previous code and configuration.
