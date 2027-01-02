---
"@notation/aws": minor
---

Add 26 optional AWS resources. Install the package of each service that you use, and import its classes from `@notation/aws/resources/<service>`:

- AWS Network Security Manager (`network-security-manager`), a new service: `NetworkSecurityManagerRule`, `NetworkSecurityManagerTemplate`, `NetworkSecurityManagerScope` and `NetworkSecurityManagerDeployment`
- Route 53 Recovery Control Config (`route53-recovery-control-config`), a new service: `Route53ApplicationRecoveryControllerCluster`, `Route53ApplicationRecoveryControllerControlPanel` and `Route53ApplicationRecoveryControllerRoutingControl`
- Route 53 Global Resolver (`route53globalresolver`), a new service: `Route53GlobalResolverGlobalResolver`, `Route53GlobalResolverDNSView`, `Route53GlobalResolverAccessSource` and `Route53GlobalResolverAccessToken`
- AWS Security Agent (`securityagent`): `SecurityAgentAgentSpace` and `SecurityAgentSecurityRequirementPack`
- Incident Manager contacts (`ssm-contacts`), a new service: `SystemsManagerIncidentManagerContactsContactChannel`, `SystemsManagerIncidentManagerContactsRotation` and `SystemsManagerIncidentManagerContactsRotationOverride`
- AWS Storage Gateway (`storage-gateway`): `StorageGatewayChapCredentials`, `StorageGatewayFileSystemAssociation` and `StorageGatewayTapePool`
- AWS Transfer Family (`transfer`): `TransferFamilyCertificate`, `TransferFamilyConnector` and `TransferFamilyHostKey`
- Amazon Managed Service for Prometheus (`amp`): `AMPWorkspace` and `AMPAnomalyDetector`
- Amazon AppStream 2.0 (`appstream`): `AppStreamStackFleetAssociation` and `AppStreamImagePermission`

They are all **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
