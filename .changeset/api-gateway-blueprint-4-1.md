---
"@notation/aws": patch
---

Changing the `Tags` of an API Gateway API or stage now updates them in place, where it used to replace the API or stage.

A stage now removes a `ClientCertificateId` that config no longer sets, and sets `DataTraceEnabled`, `DetailedMetricsEnabled` and `LoggingLevel` back to `false`, `false` and `"OFF"` when config no longer sets them. API Gateway can't remove a stage's description or throttling limits, so deploy now fails with a message saying what to set instead, where it used to leave the old value in place without saying so.

Removing a status code or a mapping from a Lambda integration's `ResponseParameters` now removes it. Before, the removal did nothing.
