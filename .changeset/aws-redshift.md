---
"@notation/aws": minor
---

Add Amazon Redshift and Redshift Serverless as optional services. All the resources are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- Install `@notation/blueprints-aws-redshift` and import from `@notation/aws/resources/redshift`: `RedshiftAuthenticationProfile`, `RedshiftClusterSecurityGroup`, `RedshiftClusterSubnetGroup`, `RedshiftEndpointAccess`, `RedshiftEndpointAuthorization`, `RedshiftEventSubscription`, `RedshiftHsmClientCertificate`, `RedshiftIdcApplication`, `RedshiftIntegration`, `RedshiftQev2IdcApplication`, `RedshiftScheduledAction`, `RedshiftSnapshotCopyGrant`, `RedshiftSnapshotSchedule` and `RedshiftUsageLimit`
- Install `@notation/blueprints-aws-redshift-serverless` and import from `@notation/aws/resources/redshift-serverless`: `RedshiftServerlessCustomDomainAssociation`, `RedshiftServerlessEndpointAccess`, `RedshiftServerlessScheduledAction`, `RedshiftServerlessSnapshot` and `RedshiftServerlessUsageLimit`
