---
"@notation/aws": minor
---

Add 27 optional AWS resources. Install the package of the service that you use, and import its classes from `@notation/aws/resources/<service>`:

- Amazon DataZone (`datazone`): `DataZoneDomain`, `DataZoneDomainUnit`, `DataZoneProject`, `DataZoneProjectProfile`, `DataZoneEnvironment`, `DataZoneEnvironmentAction`, `DataZoneEnvironmentBlueprint`, `DataZoneEnvironmentProfile`, `DataZoneDataSource`, `DataZoneSubscriptionTarget`, `DataZoneGlossaryTerm`, `DataZoneAsset`, `DataZoneAssetFilter`, `DataZoneDataProduct` and `DataZoneRule`
- AWS Elemental MediaLive (`medialive`): `MediaLiveInput`, `MediaLiveMultiplex`, `MediaLiveNetwork`, `MediaLiveCluster`, `MediaLiveNode`, `MediaLiveSdiSource`, `MediaLiveSignalMap`, `MediaLiveCloudWatchAlarmTemplate`, `MediaLiveCloudWatchAlarmTemplateGroup`, `MediaLiveEventBridgeRuleTemplate`, `MediaLiveEventBridgeRuleTemplateGroup` and `MediaLiveReservation`

They are all **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
