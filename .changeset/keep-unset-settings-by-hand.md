---
"@notation/aws": patch
---

Updates of these resources no longer remove what someone else has set and your code leaves out:

- `EventBridgeRule` keeps its schedule or event pattern, its description and its role.
- `ECSService` keeps `EnableExecuteCommand`, `EnableECSManagedTags`, `PropagateTags` and `HealthCheckGracePeriodSeconds`. The grace period still goes back to 0 when your code removes the last load balancer.
- `Route` of an API Gateway HTTP API keeps its `AuthorizationScopes`.
- `SystemsManagerMaintenanceWindow` keeps its description, time zone, start and end. It keeps its offset if the schedule can have one, such as `TUE#3`.
- `SystemsManagerPatchBaseline` keeps its description and `AvailableSecurityUpdatesComplianceStatus`.
- `SystemsManagerParameter` keeps the KMS key of a `SecureString`.
- `EMRManagedScalingPolicy` keeps its strategy and its index.
- `CodePipelinePipeline` keeps the encryption key of an artifact store.

Deploy still removes a setting that you delete from your code, or refuses if AWS can't remove it.
