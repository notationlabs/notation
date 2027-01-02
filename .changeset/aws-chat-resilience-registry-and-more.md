---
"@notation/aws": minor
---

Add 25 AWS resources. All of them are **Untested**, and none has a Blood version.

- Agent Registry: `AgentRegistryControlPublisher`
- AppFabric: `AppFabricAppBundle`
- Application Auto Scaling: `ApplicationAutoScalingScalingPolicy`
- AppRegistry: `ServiceCatalogAppRegistryApplication` and `ServiceCatalogAppRegistryAttributeGroup`
- CloudWatch Synthetics: `CloudWatchSyntheticsGroupMembership`
- IAM Identity Center: `IAMIdentityCenterApplication`, `IAMIdentityCenterPermissionSet` and `IdentityStoreGroupMembership`
- IVS Chat: `IVSChatRoom` and `IVSChatLoggingConfiguration`
- Lightsail: `LightsailContainerImage`
- Macie: `Macie2AllowList` and `Macie2FindingsFilter`
- MediaTailor: `MediaTailorPlaybackConfiguration` and `MediaTailorFunction`
- Amazon MQ: `MQConfiguration`
- OpenSearch Service: `OpenSearchApplication` and `OpenSearchIngestionStream`
- Resilience Hub: `ResilienceHubApp` and `ResilienceHubResiliencyPolicy`
- S3 Tables: `S3TablesTableBucket` and `S3TablesStorageLensConfiguration`
- Verified Permissions: `VerifiedPermissionsPolicy` and `VerifiedPermissionsPolicyTemplate`

The services are optional. Install the package of the service, such as `@notation/blueprints-aws-ivschat`, and import the classes from its path, such as `@notation/aws/resources/ivschat`.

The MediaTailor classes refuse the headers and the body of a request, because they can hold a secret that the state would store as text.
