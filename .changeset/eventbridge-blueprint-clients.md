---
"@notation/aws": minor
---

`EventBus`, `DefaultEventBus` and `EventBridgeRule` call EventBridge through the `EventBridge` client of `@notation/blueprints-aws-eventbridge`, and act on each error of their calls as the event bus, rule and target blueprints describe it. A call that EventBridge throttles, or answers with `ConcurrentModificationException` or `InternalException`, is tried again by deploy, after the SDK's own retries. An error of an EventBridge call has AWS's message, and deploy prints the service, the command, the status and AWS's error code below it.

`PutTargets` and `RemoveTargets` can answer 200 and still list a target in `FailedEntries`. When every failed entry is a `ConcurrentModificationException`, deploy now tries the operation again, in place of failing. `EventBridgeRule` reads every page of a rule's targets, in place of the first page only.

The params and read result of `EventBridgeRule` are typed by the blueprint client in place of `@aws-sdk/client-eventbridge`. A target's `DeadLetterConfig` needs an `Arn`, which EventBridge requires.
