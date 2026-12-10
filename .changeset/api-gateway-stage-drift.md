---
"@notation/aws": patch
---

An API Gateway stage whose `DefaultRouteSettings` sets only some settings no longer plans an update on every deploy. Drift detection now leaves out the settings that API Gateway fills in and config doesn't set: `DetailedMetricsEnabled` of `false`, on a WebSocket API also `DataTraceEnabled` of `false` and `LoggingLevel` of `"OFF"`, and the account's throttling limit that a stage given only the other limit gets. A setting changed to another value outside notation is still set back.

An entry of a stage's `RouteSettings` that sets only one throttling limit no longer plans an update on every deploy either. Drift detection leaves out the account's value of the other limit that API Gateway fills in, so a change made outside notation to that limit isn't detected.
