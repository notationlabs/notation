---
"@notation/aws": minor
---

Add resources for four optional services. Install the package of the service, such as `@notation/blueprints-aws-bedrock-agent`, and import the classes from its path:

- `@notation/aws/resources/bedrock-agent`: `BedrockAgentAgent`, `BedrockAgentAgentActionGroup`, `BedrockAgentAgentAlias`, `BedrockAgentDataSource`, `BedrockAgentFlow`, `BedrockAgentFlowAlias`, `BedrockAgentKnowledgeBase`, `BedrockAgentPrompt` and `BedrockAgentRetrievalInstruction`
- `@notation/aws/resources/bedrock-agentcore-control`: `BedrockAgentCoreControlBrowser`, `BedrockAgentCoreControlBrowserProfile`, `BedrockAgentCoreControlCapacityProvider`, `BedrockAgentCoreControlCodeInterpreter`, `BedrockAgentCoreControlConsentPortal`, `BedrockAgentCoreControlDataset`, `BedrockAgentCoreControlEvaluator`, `BedrockAgentCoreControlGatewayTarget`, `BedrockAgentCoreControlPaymentConnector`, `BedrockAgentCoreControlPaymentManager`, `BedrockAgentCoreControlPolicy` and `BedrockAgentCoreControlPolicyEngine`
- `@notation/aws/resources/guardduty`: `GuardDutyIpSet`, `GuardDutyThreatEntitySet`, `GuardDutyThreatIntelSet` and `GuardDutyTrustedEntitySet`
- `@notation/aws/resources/securityhub`: `SecurityHubActionTarget`, `SecurityHubAutomationRuleV2`, `SecurityHubConfigurationPolicy`, `SecurityHubConnectorV2` and `SecurityHubInsight`

All of them are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of the resources has a Blood version.
