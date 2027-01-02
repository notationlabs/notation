---
"@notation/aws": minor
---

Add nine resources for three optional services. All are **Untested**, and none has a Blood version. They only follow AWS's documentation, and deploy refuses to replace them. Install the package of the service, such as `@notation/blueprints-aws-cloudtrail`, and import the classes from its path:

- `@notation/aws/resources/cloudtrail`: `CloudTrailTrail` and `CloudTrailEventDataStore`
- `@notation/aws/resources/guardduty`: `GuardDutyDetector`, `GuardDutyFilter` and `GuardDutyMalwareProtectionPlan`
- `@notation/aws/resources/config-service`: `AWSConfigConfigurationRecorder`, `AWSConfigDeliveryChannel`, `AWSConfigConfigRule` and `AWSConfigConformancePack`

Deploy starts a new trail, and starts the configuration recorder once it has a delivery channel. Deploy lowers the retention of an event data store only if `DeleteOlderEvents` is `true`, because that deletes the older events.
