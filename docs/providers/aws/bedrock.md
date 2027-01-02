# Amazon Bedrock

Amazon Bedrock runs foundation models from several companies behind one API. Notation manages profiles that track what an app spends on a model, and versions of Bedrock flows.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                           | Manages                                         | Status       |
| :---------------------------------------------- | :---------------------------------------------- | :----------- |
| [`BedrockInferenceProfile`](#inference-profile) | A name for a model, to track its usage and cost | **Untested** |
| [`BedrockAgentFlowVersion`](#flow-version)      | A numbered copy of a flow                       | **Untested** |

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

| Resource          | Permissions                                                                                                                                      |
| :---------------- | :----------------------------------------------------------------------------------------------------------------------------------------------- |
| Inference profile | `CreateInferenceProfile`, `GetInferenceProfile`, `DeleteInferenceProfile`, `ListTagsForResource`, `TagResource` and `UntagResource` of `bedrock` |
| Flow version      | `CreateFlowVersion`, `GetFlowVersion` and `DeleteFlowVersion` of `bedrock`                                                                       |
