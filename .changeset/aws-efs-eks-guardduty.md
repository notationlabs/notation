---
"@notation/aws": minor
---

Add Amazon EFS, EKS and GuardDuty as optional services. Install the package of the service, such as `@notation/blueprints-aws-efs`, and import the classes from its path:

- `@notation/aws/resources/efs`: `EFSFileSystem`, `EFSAccessPoint`, `EFSMountTarget` and `EFSReplicationConfiguration`
- `@notation/aws/resources/eks`: `EKSAccessEntry`, `EKSAddon`, `EKSFargateProfile` and `EKSCertificateAuthority`
- `@notation/aws/resources/guardduty`: `GuardDutyCustomDetectionRuleAssociation`, `GuardDutyCustomDetectionRuleOrgConfiguration` and `GuardDutyPublishingDestination`

All of them except `EFSFileSystem` and `EFSAccessPoint` are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of the resources has a Blood version.
