---
"@notation/aws": minor
---

Add AWS IoT Core as an optional service. Install `@notation/blueprints-aws-iot` and import its 13 classes from `@notation/aws/resources/iot`:

- Devices that sign in: `IoTRoleAlias`, `IoTAuthorizer`, `IoTCertificateProvider`, `IoTPolicyVersion` and `IoTProvisioningTemplateVersion`
- Jobs and files: `IoTJobTemplate` and `IoTStream`
- Metrics and audits: `IoTFleetMetric`, `IoTCustomMetric`, `IoTDimension`, `IoTScheduledAudit`, `IoTAuditSuppression` and `IoTMitigationAction`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. Deploy never makes a new version of a policy or a provisioning template the default. They have no Blood version.
