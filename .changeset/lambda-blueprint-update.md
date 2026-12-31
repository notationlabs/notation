---
"@notation/aws": patch
---

Bring the Lambda resources up to date with their blueprints:

- Removing a setting of a function from config, such as `timeout`, `memory`, `Layers` or `LoggingConfig`, now returns the function to Lambda's default. Before, Lambda kept the old value.
- Deploy no longer plans the same update each time when `TracingConfig`, `SnapStart` or `LoggingConfig` leaves out a member that Lambda fills with its default.
- Values that Lambda refuses now fail before deploy calls AWS, such as a `timeout` over 1,800 seconds, more than 5 layers, a one-letter environment variable, or a permission for an action of another service.
- `LambdaEventSourceMapping` refuses an SQS batch size over 10 without a batching window on an update too. Lambda accepted some of these updates, and left a mapping that it refuses to create again.
