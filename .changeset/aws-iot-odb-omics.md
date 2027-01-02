---
"@notation/aws": minor
---

Add 23 optional AWS resources. Install the package of each service that you use, and import its classes from `@notation/aws/resources/<service>`:

- AWS IoT Wireless (`iot-wireless`): `IoTWirelessDeviceProfile`, `IoTWirelessServiceProfile`, `IoTWirelessMulticastGroup`, `IoTWirelessFuotaTask` and `IoTWirelessWirelessGatewayTaskDefinition`
- AWS IoT Core (`iot`): `IoTPolicyAttachment`, `IoTThingGroupMembership`, `IoTDomainConfiguration` and `IoTSecurityProfile`
- AWS IoT SiteWise (`iotsitewise`): `IoTSiteWiseGateway`, `IoTSiteWiseComputationModel`, `IoTSiteWiseProject`, `IoTSiteWiseDashboard` and `IoTSiteWiseApplication`
- Oracle Database@AWS (`odb`), a new service: `OdbAutonomousDatabase`, `OdbAutonomousDatabaseBackup`, `OdbCloudExadataInfrastructure`, `OdbCloudAutonomousVmCluster` and `OdbExascaleDbStorageVault`
- AWS HealthOmics (`omics`): `OmicsReferenceStore`, `OmicsSequenceStore`, `OmicsRunGroup` and `OmicsRunCache`

They are all **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
