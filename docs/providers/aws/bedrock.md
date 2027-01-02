# Amazon Bedrock

Amazon Bedrock runs foundation models from several companies behind one API. Notation manages profiles that track what an app spends on a model, models that you bring or deploy yourself, policies that check answers, and versions of Bedrock flows.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class                                                            | Manages                                              | Status       |
| :--------------------------------------------------------------- | :--------------------------------------------------- | :----------- |
| [`BedrockInferenceProfile`](#inference-profile)                  | A name for a model, to track its usage and cost      | **Untested** |
| [`BedrockAgentFlowVersion`](#flow-version)                       | A numbered copy of a flow                            | **Untested** |
| [`BedrockCustomModel`](#custom-model)                            | A model that you import                              | **Untested** |
| [`BedrockMarketplaceModelEndpoint`](#marketplace-model-endpoint) | A model of Bedrock Marketplace on your own instances | **Untested** |
| [`BedrockAutomatedReasoningPolicy`](#automated-reasoning-policy) | Rules that the answers of a model must follow        | **Untested** |

These are two [optional services](./overview.md#optional-services) with their own packages. Install the ones that you use:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-bedrock")
@pm.add("@notation/blueprints-aws-bedrock-agent")
```

For agents that run in AgentCore, see [Amazon Bedrock AgentCore](./bedrock-agentcore.md).

## Inference profile

If two apps call the same model, the bill doesn't show which of them caused the cost. Give each app an inference profile with tags, and call the model through the profile:

```ts [infra/summaries.ts]
import { deployment } from "@notation/core";
import { BedrockInferenceProfile } from "@notation/aws/resources/bedrock";

const { app, stage } = deployment();

export const summaries = new BedrockInferenceProfile("summaries", {
  config: {
    InferenceProfileName: `${app}-${stage}-summaries`,
    ModelSource: {
      copyFrom:
        "arn:aws:bedrock:eu-west-1::foundation-model/amazon.nova-lite-v1:0",
    },
    Tags: { team: "editorial" },
  },
});
```

`copyFrom` is the ARN of a foundation model, for calls in one region. It can also be the ARN of a cross-region inference profile that AWS provides. Use the output `InferenceProfileArn` as the model ID in your code.

**Only `Tags` can change.** For another name, description or model, declare a profile with a new resource ID, move your app to it, then remove the old one. Deploy doesn't notice if the live profile differs from your code.

## Custom model

A custom model is a copy in Bedrock of a model that you trained elsewhere, such as an Amazon Nova model from SageMaker AI:

```ts [infra/summaries.ts]
import { BedrockCustomModel } from "@notation/aws/resources/bedrock";

export const ownModel = new BedrockCustomModel("summaries:model", {
  config: {
    ModelName: "shop-summaries",
    ModelSourceConfig: {
      s3DataSource: { s3Uri: "s3://shop-models/summaries/" },
    },
    RoleArn: "arn:aws:iam::111122223333:role/bedrock-import",
  },
});
```

Set exactly one source: `ModelSourceConfig` for files in S3, or `CustomModelDataSource` for the ARN of a SageMaker model package. `RoleArn` lets Bedrock read the files, and `ModelKmsKeyArn` encrypts the model. Deploy waits until the import is done.

**Only `Tags` can change.** For a new version of the model, declare another resource with a new ID and name. Deploy doesn't compare the other parameters with the live model.

**Destroying the resource deletes the model from Bedrock.** The source stays. Notation has no resource for the deployment that serves the model, so create it outside Notation.

## Marketplace model endpoint

Models of Bedrock Marketplace run on instances that only you use. This creates a SageMaker endpoint for one and registers it with Bedrock:

```ts [infra/summaries.ts]
import { BedrockMarketplaceModelEndpoint } from "@notation/aws/resources/bedrock";

export const endpoint = new BedrockMarketplaceModelEndpoint(
  "summaries:endpoint",
  {
    config: {
      EndpointName: "shop-summaries",
      ModelSourceIdentifier:
        "arn:aws:sagemaker:eu-west-1:aws:hub-content/SageMakerPublicHub/Model/huggingface-llm-example/1.0.0",
      EndpointConfig: {
        sageMaker: {
          initialInstanceCount: 1,
          instanceType: "ml.g5.2xlarge",
          executionRole: "arn:aws:iam::111122223333:role/bedrock-endpoint",
        },
      },
    },
  },
);
```

**AWS bills the instances until you destroy the endpoint**, even if nobody uses the model.

All three parameters are required, and only `EndpointConfig` can change. The output `EndpointArn` is the model ID in your code. Notation doesn't manage the tags of an endpoint.

Notation can't accept the license of a model for you. Deploy fails for a model that needs it, so create that endpoint outside Notation.

## Automated Reasoning policy

An Automated Reasoning policy holds rules in formal logic. A guardrail uses it to check whether an answer of a model follows them:

```ts [infra/summaries.ts]
import { BedrockAutomatedReasoningPolicy } from "@notation/aws/resources/bedrock";

export const returns = new BedrockAutomatedReasoningPolicy("returns", {
  config: {
    AutomatedReasoningPolicyName: "shop-returns",
    PolicyDefinition: {
      version: "1.0",
      variables: [
        {
          name: "daysSinceDelivery",
          type: "int",
          description: "The days since the customer got the order",
        },
        {
          name: "canReturn",
          type: "bool",
          description: "Whether the customer can return the order",
        },
      ],
      rules: [
        {
          id: "A1B2C3D4E5F6", // <- a capital letter, then 11 capitals or digits
          expression: "(=> (> daysSinceDelivery 30) (not canReturn))",
        },
      ],
    },
  },
});
```

`AutomatedReasoningPolicyName` and `PolicyDefinition` are required. They can change, and so can `Description` and `Tags`. `KmsKeyId` can't.

**Deploy doesn't read the definition back.** If someone changes the policy in the console, deploy doesn't notice, and the next change of the resource overwrites their rules.

A guardrail uses a numbered version of the policy. AWS's documentation disagrees on whether a change of the policy makes a new version or only changes the draft. Create the versions and tests outside Notation. AWS refuses to delete a policy that still has any, so delete them first. A destroy deletes the definition.

## Flow version

A Bedrock flow connects prompts, models and other steps. Its draft changes while you edit it. A version is a copy of the draft that can't change:

```ts [infra/summaries.ts]
import { BedrockAgentFlowVersion } from "@notation/aws/resources/bedrock-agent";

export const flowV1 = new BedrockAgentFlowVersion("summaries:flow:1", {
  config: { FlowId: "FLOW123456", Description: "First release" },
});
```

Notation doesn't manage the flow itself. Create and prepare it outside Notation, and use its ID. The output `Version` is the number that AWS assigns.

**Deploy doesn't make another version when the flow changes.** Declare a second version with a new resource ID. If you remove a version from your code, deploy deletes its copy of the flow. AWS refuses to delete a version that is in use, such as by an alias.

## Permissions

| Resource                   | Permissions                                                                                                                                                                                                |
| :------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inference profile          | `CreateInferenceProfile`, `GetInferenceProfile`, `DeleteInferenceProfile`, `ListTagsForResource`, `TagResource` and `UntagResource` of `bedrock`                                                           |
| Custom model               | `CreateCustomModel`, `GetCustomModel`, `DeleteCustomModel`, `ListTagsForResource`, `TagResource` and `UntagResource` of `bedrock`, and `iam:PassRole` for `RoleArn`                                        |
| Marketplace model endpoint | `CreateMarketplaceModelEndpoint`, `GetMarketplaceModelEndpoint`, `UpdateMarketplaceModelEndpoint` and `DeleteMarketplaceModelEndpoint` of `bedrock`, and `iam:PassRole` for `executionRole`                |
| Automated Reasoning policy | `CreateAutomatedReasoningPolicy`, `GetAutomatedReasoningPolicy`, `UpdateAutomatedReasoningPolicy`, `DeleteAutomatedReasoningPolicy`, `ListTagsForResource`, `TagResource` and `UntagResource` of `bedrock` |
| Flow version               | `CreateFlowVersion`, `GetFlowVersion` and `DeleteFlowVersion` of `bedrock`                                                                                                                                 |
