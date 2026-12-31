---
"@notation/aws": minor
"@notation/reconciler": patch
---

Add `scheduler.Schedule` to `@notation/aws/resources`, which manages an EventBridge Scheduler schedule. Set its name, its group and the ARN of a role that `scheduler.amazonaws.com` can assume. Deploy updates a schedule in place, and replaces it when its name or group changes. Deploy doesn't take over a schedule that it didn't create.
