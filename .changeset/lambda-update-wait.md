---
"@notation/aws": patch
---

A deploy that updates a Lambda function now finishes only once Lambda has finished the update. While an update is in progress, Lambda runs the previous code and configuration, so an invocation right after the deploy could run them.
