---
"@notation/aws": patch
---

A deploy that updates a Lambda function now finishes only once Lambda has applied the update. While an update is in progress, Lambda runs the previous code, so an invocation right after the deploy could run it.
