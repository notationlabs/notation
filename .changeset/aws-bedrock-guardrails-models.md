---
"@notation/aws": minor
---

Add seven resources of Amazon Bedrock. Install `@notation/blueprints-aws-bedrock`, and import the classes from `@notation/aws/resources/bedrock`:

- `BedrockGuardrail` and `BedrockGuardrailVersion` check the prompts and answers of a model
- `BedrockImportedModel` imports a model from S3
- `BedrockCustomModelDeployment` serves a custom model on demand
- `BedrockProvisionedModelThroughput` buys capacity for a model. `CommitmentDuration` is required, because a commitment can't be ended early
- `BedrockPromptRouter` sends each prompt to one of two models
- `BedrockResourcePolicy` lets other accounts use a guardrail, a model or a knowledge base

All of them are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
