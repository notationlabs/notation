# Amazon Bedrock

Amazon Bedrock runs foundation models from several companies behind one API. Notation manages agents, knowledge bases, prompts and flows, and profiles that track what an app spends on a model.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                        | Manages                                                    | Status       |
| :----------------------------------------------------------- | :--------------------------------------------------------- | :----------- |
| [`BedrockInferenceProfile`](#inference-profile)              | A name for a model, to track its usage and cost            | **Untested** |
| [`BedrockAgentAgent`](#agent)                                | An agent that answers users and calls your functions       | **Untested** |
| [`BedrockAgentAgentActionGroup`](#action-group)              | The functions that an agent can call                       | **Untested** |
| [`BedrockAgentAgentAlias`](#agent-alias)                     | A fixed name for one version of an agent                   | **Untested** |
| [`BedrockAgentKnowledgeBase`](#knowledge-base)               | An index of your documents that models can search          | **Untested** |
| [`BedrockAgentDataSource`](#data-source)                     | The documents of a knowledge base                          | **Untested** |
| [`BedrockAgentRetrievalInstruction`](#retrieval-instruction) | How answers from a knowledge base are searched and written | **Untested** |
| [`BedrockAgentPrompt`](#prompt)                              | A prompt in the prompt library                             | **Untested** |
| [`BedrockAgentFlow`](#flow)                                  | A flow that connects prompts, models and other steps       | **Untested** |
| [`BedrockAgentFlowVersion`](#flow-version)                   | A numbered copy of a flow                                  | **Untested** |
| [`BedrockAgentFlowAlias`](#flow-alias)                       | A fixed name for one version of a flow                     | **Untested** |

These are two [optional services](./overview.md#optional-services) with their own packages. Install the ones that you use:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-bedrock")
@pm.add("@notation/blueprints-aws-bedrock-agent")
```

The classes that start with `BedrockAgent` come from `@notation/aws/resources/bedrock-agent`.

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

## Agent

**AWS no longer opens Bedrock Agents to new customers.** Accounts that already use it can still create agents:

```ts [infra/support.ts]
import { BedrockAgentAgent } from "@notation/aws/resources/bedrock-agent";

export const support = new BedrockAgentAgent("support", {
  config: {
    AgentName: "shop-support",
    FoundationModel: "amazon.nova-lite-v1:0",
    Instruction:
      "You answer questions about orders, deliveries and returns of a shop.",
    AgentResourceRoleArn: "arn:aws:iam::123456789012:role/shop-support-agent",
  },
});
```

Deploy changes the working draft of the agent, whose version is `"DRAFT"`. **It doesn't prepare the draft or make versions.** After a change of the agent or its action groups, prepare the draft yourself with `aws bedrock-agent prepare-agent`, then test it. AWS can make a numbered version when you create an alias in its console.

The resource doesn't manage `additionalModelRequestFields` of a prompt configuration. It refuses the field in your code. Destroying an agent also deletes its versions and aliases. AWS refuses this while the agent is in use.

## Action group

This lets the agent call a Lambda function to look up an order:

```ts [infra/support.ts]
import { BedrockAgentAgentActionGroup } from "@notation/aws/resources/bedrock-agent";

export const orders = new BedrockAgentAgentActionGroup("support:orders", {
  config: {
    AgentId: support.outputRef("AgentId"),
    AgentVersion: "DRAFT",
    ActionGroupName: "orders",
    ActionGroupExecutor: {
      lambda: "arn:aws:lambda:eu-west-1:123456789012:function:shop-orders",
    },
    FunctionSchema: {
      functions: [
        {
          name: "get_order",
          description: "Finds an order by its number",
          parameters: { number: { type: "string", required: true } },
        },
      ],
    },
  },
});
```

Use either `FunctionSchema` or `ApiSchema`, which is an OpenAPI schema. Leave out `Description` if you set `ParentActionGroupSignature`. The function also needs a permission that lets Bedrock invoke it.

## Agent alias

Your app calls an agent through an alias, which points to one of its versions:

```ts [infra/support.ts]
import { BedrockAgentAgentAlias } from "@notation/aws/resources/bedrock-agent";

export const live = new BedrockAgentAgentAlias("support:live", {
  config: {
    AgentId: support.outputRef("AgentId"),
    AgentAliasName: "live",
    RoutingConfiguration: [{ agentVersion: "1" }],
  },
});
```

To release another version, change `RoutingConfiguration`. It is required, because AWS makes a new version of the agent whenever a request leaves it out. Deploy waits until the alias is ready, but doesn't pause or resume its traffic. Once set, `Description` can't be removed.

Bedrock can also let agents work together. Notation doesn't manage that association, because AWS doesn't document whether a repeated one changes an existing one.

## Knowledge base

A knowledge base turns documents into embeddings, so that a model can search them. This one keeps them in an index of S3 Vectors:

```ts [infra/handbook.ts]
import { BedrockAgentKnowledgeBase } from "@notation/aws/resources/bedrock-agent";

export const handbook = new BedrockAgentKnowledgeBase("handbook", {
  config: {
    KnowledgeBaseName: "shop-handbook",
    RoleArn: "arn:aws:iam::123456789012:role/shop-handbook",
    KnowledgeBaseConfiguration: {
      type: "VECTOR",
      vectorKnowledgeBaseConfiguration: {
        embeddingModelArn:
          "arn:aws:bedrock:eu-west-1::foundation-model/amazon.titan-embed-text-v2:0",
      },
    },
    StorageConfiguration: {
      type: "S3_VECTORS",
      s3VectorsConfiguration: {
        indexArn:
          "arn:aws:s3vectors:eu-west-1:123456789012:bucket/shop-vectors/index/handbook",
      },
    },
  },
});
```

The vector store must exist first. `KnowledgeBaseConfiguration` and `StorageConfiguration` can't change, and deploy doesn't notice a change of them in AWS. Credentials of a store such as Pinecone stay in Secrets Manager, and the config has only the ARN of the secret.

The resource doesn't manage `modelConfiguration` of the embedding model. Once set, `Description`, `UserContextModeForRetrieval` and `TrustedIdentitySources` can't be removed.

Remove the knowledge base from your agents before you destroy it. The vector store stays.

## Data source

```ts [infra/handbook.ts]
import { BedrockAgentDataSource } from "@notation/aws/resources/bedrock-agent";

export const pages = new BedrockAgentDataSource("handbook:pages", {
  config: {
    KnowledgeBaseId: handbook.outputRef("KnowledgeBaseId"),
    DataSourceName: "pages",
    DataSourceConfiguration: {
      type: "S3",
      s3Configuration: { bucketArn: "arn:aws:s3:::shop-handbook" },
    },
    DataDeletionPolicy: "RETAIN",
  },
});
```

Deploy connects the source, but **doesn't import the documents**. Start an ingestion job after the first deploy and when the documents change.

`DataDeletionPolicy` decides what happens to the embeddings when you destroy the source. **With `"DELETE"`, which is the default, AWS deletes them too.** `"RETAIN"` keeps them in the vector store. The documents always stay.

The source can be S3, a website, Confluence, Salesforce or SharePoint. The resource doesn't manage these settings:

- The connectors of managed knowledge bases, in `managedKnowledgeBaseConnectorConfiguration`
- `chunkingConfiguration`, because it can't change later. AWS splits the documents in its default way

`KnowledgeBaseId` can't change. Once set, the optional parameters can't be removed.

## Retrieval instruction

This tells a model how to search a knowledge base and how to write the answer:

```ts [infra/handbook.ts]
import { BedrockAgentRetrievalInstruction } from "@notation/aws/resources/bedrock-agent";

export const tone = new BedrockAgentRetrievalInstruction("handbook:tone", {
  config: {
    RetrievalInstructionName: "handbook-tone",
    Instruction: {
      persona: "You are a friendly assistant for shop employees.",
      answerPolicy: "Answer only from the handbook.",
    },
  },
});
```

`Instruction` has up to four parts: `retrievalGuidance`, `persona`, `answerFormat` and `answerPolicy`. AWS reviews the text, and deploy waits for the result. If AWS rejects an update, the earlier text stays in use. Only `Instruction`, `Description` and `Tags` can change.

Delete the numbered versions of an instruction before you destroy it.

## Prompt

```ts [infra/summaries.ts]
import { BedrockAgentPrompt } from "@notation/aws/resources/bedrock-agent";

export const summarize = new BedrockAgentPrompt("summarize", {
  config: {
    PromptName: "summarize",
    DefaultVariant: "short",
    Variants: [
      {
        name: "short",
        templateType: "TEXT",
        modelId: "amazon.nova-lite-v1:0",
        templateConfiguration: {
          text: {
            text: "Summarize this text in two sentences: {{text}}",
            inputVariables: [{ name: "text" }],
          },
        },
      },
    ],
  },
});
```

`DefaultVariant` must be the name of one of the `Variants`. Deploy changes the draft of the prompt, and doesn't make numbered versions.

A variant can't have `additionalModelRequestFields` or a `toolSpec` here, because their JSON has no documented shape. Never put a secret in a prompt, because state keeps the text.

**Destroying a prompt also deletes its versions.** Remove it from your flows first.

## Flow

A flow connects prompts, models and other steps. This one returns its input:

```ts [infra/summaries.ts]
import { BedrockAgentFlow } from "@notation/aws/resources/bedrock-agent";

export const flow = new BedrockAgentFlow("summaries:flow", {
  config: {
    FlowName: "summaries",
    ExecutionRoleArn: "arn:aws:iam::123456789012:role/summaries-flow",
    Definition: {
      nodes: [
        {
          name: "start",
          type: "Input",
          configuration: { input: {} },
          outputs: [{ name: "document", type: "String" }],
        },
        {
          name: "end",
          type: "Output",
          configuration: { output: {} },
          inputs: [{ name: "document", type: "String", expression: "$.data" }],
        },
      ],
      connections: [
        {
          name: "startToEnd",
          type: "Data",
          source: "start",
          target: "end",
          configuration: {
            data: { sourceOutput: "document", targetInput: "document" },
          },
        },
      ],
    },
  },
});
```

Deploy changes the draft of the flow. **It doesn't prepare the draft**, so run `aws bedrock-agent prepare-flow` before you test the flow or make a version of it.

In a node, leave out `additionalModelRequestFields` and `toolSpec`, as in a prompt. Never put a secret in the code of an inline code node, because state keeps it.

**Destroying a flow also deletes its versions and aliases.** AWS refuses this while the flow is in use.

## Flow version

The draft of a flow changes while you edit it. A version is a copy of the draft that can't change:

```ts [infra/summaries.ts]
import { BedrockAgentFlowVersion } from "@notation/aws/resources/bedrock-agent";

export const flowV1 = new BedrockAgentFlowVersion("summaries:flow:1", {
  config: { FlowId: "FLOW123456", Description: "First release" },
});
```

Prepare the flow first. `FlowId` can also be the output of a [flow](#flow) in your code. The output `Version` is the number that AWS assigns.

**Deploy doesn't make another version when the flow changes.** Declare a second version with a new resource ID. If you remove a version from your code, deploy deletes its copy of the flow. AWS refuses to delete a version that is in use, such as by an alias.

## Flow alias

Your app runs a flow through an alias, which points to one of its versions:

```ts [infra/summaries.ts]
import { BedrockAgentFlowAlias } from "@notation/aws/resources/bedrock-agent";

export const live = new BedrockAgentFlowAlias("summaries:live", {
  config: {
    FlowId: flow.outputRef("FlowId"),
    FlowAliasName: "live",
    RoutingConfiguration: [{ flowVersion: "1" }],
  },
});
```

To release another version, change `flowVersion`.

## Permissions

| Resource              | Permissions                                                                                                                                                                                                         |
| :-------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Inference profile     | `CreateInferenceProfile`, `GetInferenceProfile`, `DeleteInferenceProfile`, `ListTagsForResource`, `TagResource` and `UntagResource` of `bedrock`                                                                    |
| Agent                 | `CreateAgent`, `GetAgent`, `UpdateAgent` and `DeleteAgent` of `bedrock`, and `iam:PassRole` for its role                                                                                                            |
| Action group          | `CreateAgentActionGroup`, `GetAgentActionGroup`, `UpdateAgentActionGroup` and `DeleteAgentActionGroup` of `bedrock`                                                                                                 |
| Agent alias           | `CreateAgentAlias`, `GetAgentAlias`, `UpdateAgentAlias` and `DeleteAgentAlias` of `bedrock`                                                                                                                         |
| Knowledge base        | `CreateKnowledgeBase`, `GetKnowledgeBase`, `UpdateKnowledgeBase` and `DeleteKnowledgeBase` of `bedrock`, and `iam:PassRole` for its role. A store outside AWS also needs `bedrock:AssociateThirdPartyKnowledgeBase` |
| Data source           | `CreateDataSource`, `GetDataSource`, `UpdateDataSource` and `DeleteDataSource` of `bedrock`                                                                                                                         |
| Retrieval instruction | `CreateRetrievalInstruction`, `GetRetrievalInstruction`, `UpdateRetrievalInstruction` and `DeleteRetrievalInstruction` of `bedrock`                                                                                 |
| Prompt                | `CreatePrompt`, `GetPrompt`, `UpdatePrompt` and `DeletePrompt` of `bedrock`                                                                                                                                         |
| Flow                  | `CreateFlow`, `GetFlow`, `UpdateFlow` and `DeleteFlow` of `bedrock`, and `iam:PassRole` for its role                                                                                                                |
| Flow version          | `CreateFlowVersion`, `GetFlowVersion` and `DeleteFlowVersion` of `bedrock`                                                                                                                                          |
| Flow alias            | `CreateFlowAlias`, `GetFlowAlias`, `UpdateFlowAlias` and `DeleteFlowAlias` of `bedrock`                                                                                                                             |

Resources with `Tags` also need `ListTagsForResource`, `TagResource` and `UntagResource` of `bedrock`. Action groups, data sources and flow versions have no tags.
