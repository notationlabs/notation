---
"@notation/aws": minor
---

Add 17 resources of optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-transcribe`, and import its classes from the path of the service, such as `@notation/aws/resources/transcribe`:

- `bedrock`: `BedrockInferenceProfile`
- `bedrock-agent`: `BedrockAgentFlowVersion`
- `bedrock-agentcore-control`: `BedrockAgentCoreControlAgentRuntimeEndpoint`, `BedrockAgentCoreControlHarnessEndpoint`, `BedrockAgentCoreControlGatewayRule`, `BedrockAgentCoreControlGatewayRateLimit`, `BedrockAgentCoreControlWorkloadIdentity` and `BedrockAgentCoreControlApiKeyCredentialProvider`
- `lex-models-v2`: `AmazonLexV2BotVersion`, `AmazonLexV2BotReplica` and `AmazonLexV2ResourcePolicy`
- `transcribe`: `TranscribeVocabulary`, `TranscribeVocabularyFilter` and `TranscribeCallAnalyticsCategory`
- `rekognition`: `RekognitionCollection` and `RekognitionDataset`
- `qbusiness`: `QBusinessWebExperience`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
