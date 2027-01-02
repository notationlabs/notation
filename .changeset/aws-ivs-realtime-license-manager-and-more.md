---
"@notation/aws": minor
---

Add 25 AWS resources. All are Untested, so plan and deploy refuse to replace them, and none has a Blood version.

- End User Messaging SMS: `EndUserMessagingPhoneNumber`, `EndUserMessagingKeyword`, `EndUserMessagingOptedOutNumber`, `EndUserMessagingProtectConfigurationNumberOverride` and `EndUserMessagingNotifyConfiguration`
- Amazon Q in Connect: `QConnectAssistant`, `QConnectAIPrompt`, `QConnectAIGuardrail`, `QConnectAIAgent` and `QConnectQuickResponse`
- Amazon FSx: `FSxStorageVirtualMachine`, `FSxSnapshotPolicy`, `FSxSnapmirrorPolicy`, `FSxClusterPeer` and `FSxStorageVirtualMachinePeer`
- IVS Real-Time Streaming: `IVSRealTimeStage`, `IVSRealTimeIngestConfiguration`, `IVSRealTimeStorageConfiguration` and `IVSRealTimeEncoderConfiguration`
- Amazon Lex: `AmazonLexV2Bot`, `AmazonLexV2BotAlias` and `AmazonLexV2Intent`
- License Manager: `LicenseManagerAssetRuleset`, `LicenseManagerAssetGroup` and `LicenseManagerReportGenerator`

All these services are optional. Install the package of the service, such as `@notation/blueprints-aws-ivs-realtime`, and import the classes from its path, such as `@notation/aws/resources/ivs-realtime`.
