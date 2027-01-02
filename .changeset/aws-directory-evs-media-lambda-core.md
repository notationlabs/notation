---
"@notation/aws": minor
---

Add 28 AWS resources. All are Untested, and none has a Blood version.

- Directory Service: `DirectoryServiceTrust`, `DirectoryServiceConditionalForwarder`, `DirectoryServiceLogSubscription`, `DirectoryServiceSnapshot`, `DirectoryServiceClientAuthentication`, `DirectoryServiceCaEnrollmentPolicy` and `DirectoryServiceDirectoryDataAccess`
- Entity Resolution: `EntityResolutionSchemaMapping`, `EntityResolutionIdNamespace` and `EntityResolutionIdMappingWorkflow`
- Elastic VMware Service: `EVSEnvironmentHost` and `EVSVmEntitlement`
- IoT Core: `IoTCommand`, `IoTPackageVersion`, `IoTProvisioningTemplate` and `IoTSecurityProfileAttachment`
- Lambda Core: `LambdaCoreRuntime`, `LambdaCoreRuntimeVersion`, `LambdaCoreRuntimeAlias` and `LambdaCoreNetworkConnector`
- MediaConvert: `MediaConvertQueue` and `MediaConvertPreset`
- MediaPackage VOD: `MediaPackageVodPackagingGroup`, `MediaPackageVodPackagingConfiguration` and `MediaPackageVodAsset`
- Resilience Hub: `ResilienceHubV2InputSource`, `ResilienceHubV2Assertion` and `ResilienceHubV2TestTemplate`

These services are optional. Install the package of the service, such as `@notation/blueprints-aws-evs`, and import the classes from its path, such as `@notation/aws/resources/evs`.
