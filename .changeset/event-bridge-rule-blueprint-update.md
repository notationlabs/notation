---
"@notation/aws": patch
---

Bring `EventBridgeRule` up to date with its blueprint:

- Deploy no longer puts the same targets again each time when the config lists them in another order than EventBridge, or leaves out the defaults of an ECS target.
- Deploy no longer replaces a rule each time when `EventBusName` is the ARN of the bus.
- Deploy enables a rule that was disabled outside Notation when the config sets no `State`. This includes the rules of `schedule()`.
- A schedule that EventBridge refuses, such as `rate(5, "minute")` or `rate(1.5, "minutes")`, now fails before deploy calls AWS. So do a schedule on a custom bus, a rule without a pattern or a schedule, and targets that EventBridge refuses.
