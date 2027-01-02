---
"@notation/aws": minor
---

Add 31 resources of 5 optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-ivs`, and import its classes from the path of the service, such as `@notation/aws/resources/ivs`:

- `appconfig`: `AppConfigApplication`, `AppConfigConfigurationProfile`, `AppConfigDeploymentStrategy`, `AppConfigEnvironment` and `AppConfigExperimentDefinition`
- `cleanroomsml`: `CleanRoomsMLAudienceGenerationJob`, `CleanRoomsMLAudienceModel`, `CleanRoomsMLConfiguredAudienceModel`, `CleanRoomsMLConfiguredModelAlgorithm`, `CleanRoomsMLConfiguredModelAlgorithmAssociation` and `CleanRoomsMLTrainingDataset`
- `device-farm`: `DeviceFarmDevicePool`, `DeviceFarmInstanceProfile`, `DeviceFarmNetworkProfile`, `DeviceFarmProject`, `DeviceFarmTestGridProject` and `DeviceFarmVPCEConfiguration`
- `ivs`: `IvsAdConfiguration`, `IvsChannel`, `IvsFailoverSlateConfiguration`, `IvsPlaybackKeyPair`, `IvsPlaybackRestrictionPolicy`, `IvsRecordingConfiguration` and `IvsStreamKey`
- `workmail`: `WorkMailAlias`, `WorkMailAvailabilityConfiguration`, `WorkMailGroup`, `WorkMailImpersonationRole`, `WorkMailMobileDeviceAccessRule`, `WorkMailResource` and `WorkMailUser`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
