---
"@notation/resource": minor
"@notation/reconciler": minor
"@notation/aws": minor
---

A computed output in a resource schema can now be marked `immutable: true`, which declares that only a replace changes it. `resource["~state"].outputRef(key)` can read such an output, and also a computed `primaryKey`, which counts as immutable without the flag. Before, `~state` could read only params.

The types cannot check this claim, so deploy checks it after each update. When an update changes an immutable computed output or a computed `primaryKey`, deploy records the new value and then fails with an error that names the output.

These AWS outputs are now immutable: `LambdaFunction.FunctionArn`, `Queue.QueueArn`, `LambdaIamRole.Arn` and `RoleId`, `EventBus.Arn`, `DefaultEventBus.Arn`, `EventBridgeRule.Arn`, `LambdaEventSourceMapping.EventSourceMappingArn` and `Api.ExecuteApiSourceArn`.
