---
"@notation/aws": minor
---

Add 24 resources of six optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-mediatailor`, and import its classes from the path of the service, such as `@notation/aws/resources/mediatailor`:

- `mediatailor`: `MediaTailorSourceLocation`, `MediaTailorVodSource`, `MediaTailorLiveSource`, `MediaTailorChannel` and `MediaTailorPrefetchSchedule`
- `appstream`: `AppStreamStack`, `AppStreamStackTheme`, `AppStreamEntitlement`, `AppStreamUser`, `AppStreamApplicationFleetAssociation` and `AppStreamAppBlockBuilderAppBlockAssociation`
- `ses`: `SESReceiptRule`, `SESReceiptFilter`, `SESEmailTemplate` and `SESCustomVerificationEmailTemplate`
- `securityhub`: `SecurityHubAggregatorV2` and `SecurityHubFindingAggregator`
- `securityagent`: `SecurityAgentApplication`, `SecurityAgentMembership`, `SecurityAgentCodeReview` and `SecurityAgentThreatModel`
- `iottwinmaker`: `IoTTwinMakerWorkspace`, `IoTTwinMakerScene` and `IoTTwinMakerSyncJob`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
