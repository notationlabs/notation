# Amazon Bedrock

Amazon Bedrock runs foundation models from several companies behind one API. Notation manages agents, knowledge bases, prompts and flows, models that you bring or deploy yourself, guardrails that check prompts and answers, and profiles that track what an app spends on a model.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class                                                            | Manages                                                    | Status       |
| :--------------------------------------------------------------- | :--------------------------------------------------------- | :----------- |
| [`BedrockInferenceProfile`](#inference-profile)                  | A name for a model, to track its usage and cost            | **Untested** |
| [`BedrockCustomModel`](#custom-model)                            | A model that you import                                    | **Untested** |
| [`BedrockMarketplaceModelEndpoint`](#marketplace-model-endpoint) | A model of Bedrock Marketplace on your own instances       | **Untested** |
| [`BedrockImportedModel`](#imported-model)                        | A model whose files Bedrock imports from S3                | **Untested** |
| [`BedrockCustomModelDeployment`](#custom-model-deployment)       | Serves a custom model on demand                            | **Untested** |
| [`BedrockProvisionedModelThroughput`](#provisioned-throughput)   | Capacity that you buy for a model                          | **Untested** |
| [`BedrockPromptRouter`](#prompt-router)                          | Sends each prompt to one of two models                     | **Untested** |
| [`BedrockGuardrail`](#guardrail)                                 | Filters for prompts and answers                            | **Untested** |
| [`BedrockGuardrailVersion`](#guardrail-version)                  | A numbered copy of a guardrail                             | **Untested** |
| [`BedrockAutomatedReasoningPolicy`](#automated-reasoning-policy) | Rules that the answers of a model must follow              | **Untested** |
| [`BedrockResourcePolicy`](#resource-policy)                      | Who else can use a guardrail, model or knowledge base      | **Untested** |
| [`BedrockAgentAgent`](#agent)                                    | An agent that answers users and calls your functions       | **Untested** |
| [`BedrockAgentAgentActionGroup`](#action-group)                  | The functions that an agent can call                       | **Untested** |
| [`BedrockAgentAgentAlias`](#agent-alias)                         | A fixed name for one version of an agent                   | **Untested** |
| [`BedrockAgentKnowledgeBase`](#knowledge-base)                   | An index of your documents that models can search          | **Untested** |
| [`BedrockAgentDataSource`](#data-source)                         | The documents of a knowledge base                          | **Untested** |
| [`BedrockAgentRetrievalInstruction`](#retrieval-instruction)     | How answers from a knowledge base are searched and written | **Untested** |
| [`BedrockAgentPrompt`](#prompt)                                  | A prompt in the prompt library                             | **Untested** |
| [`BedrockAgentFlow`](#flow)                                      | A flow that connects prompts, models and other steps       | **Untested** |
| [`BedrockAgentFlowVersion`](#flow-version)                       | A numbered copy of a flow                                  | **Untested** |
| [`BedrockAgentFlowAlias`](#flow-alias)                           | A fixed name for one version of a flow                     | **Untested** |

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

**Destroying the resource deletes the model from Bedrock.** The source stays. To use the model, give it a [deployment](#custom-model-deployment) or a [provisioned throughput](#provisioned-throughput).

## Imported model

An imported model has an open architecture, such as Llama or Mistral, and its files are in your S3 bucket:

```ts [infra/summaries.ts]
import { BedrockImportedModel } from "@notation/aws/resources/bedrock";

export const llama = new BedrockImportedModel("summaries:llama", {
  config: {
    ImportedModelName: "shop-summaries",
    RoleArn: "arn:aws:iam::111122223333:role/bedrock-import",
    ModelDataSource: {
      s3DataSource: { s3Uri: "s3://shop-models/llama/" },
    },
  },
});
```

Deploy starts an import job and waits for it. If the import takes longer than about 25 minutes, deploy stops waiting, and the next deploy continues with the same job. An account can run one import at a time, so a second model waits for the first. Use the output `ModelArn` as the model ID in your code.

`RoleArn` lets Bedrock read the files. `ImportedModelKmsKeyId` encrypts the model, and `VpcConfig` runs the job in your VPC.

**Only `Tags` can change.** For new files, declare another model with a new ID and name, move your app to it, then remove the old one. Deploy doesn't compare the other parameters with the live model.

**Destroying the resource deletes the model from Bedrock.** The files in S3 stay, and so does the record of the job. Bedrock can't stop a running import, so destroy waits for its end.

## Custom model deployment

A deployment serves a [custom model](#custom-model) on demand, and you pay for what you use:

```ts [infra/summaries.ts]
import { BedrockCustomModelDeployment } from "@notation/aws/resources/bedrock";

export const live = new BedrockCustomModelDeployment("summaries:live", {
  config: {
    ModelDeploymentName: "shop-summaries",
    ModelArn: ownModel.outputRef("ModelArn"),
  },
});
```

Use the output `CustomModelDeploymentArn` as the model ID in your code. It stays the same when you change `ModelArn`, so your app doesn't need a change for a new version of the model. Deploy waits until the new model is in use.

`ModelDeploymentName` and `Description` can't change. Bedrock doesn't serve every model on demand. If it refuses yours, buy a [provisioned throughput](#provisioned-throughput).

**After you destroy the deployment, its ARN stops working.** The model stays.

## Provisioned throughput

A provisioned throughput is capacity that only you use. **AWS bills it by the hour until you destroy it, even if nobody uses the model.**

```ts [infra/summaries.ts]
import { BedrockProvisionedModelThroughput } from "@notation/aws/resources/bedrock";

export const capacity = new BedrockProvisionedModelThroughput(
  "summaries:capacity",
  {
    config: {
      ProvisionedModelName: "shop-summaries",
      ModelId: ownModel.outputRef("ModelArn"),
      ModelUnits: 1,
      CommitmentDuration: "NoCommitment", // <- you can delete it at any time
    },
  },
);
```

`CommitmentDuration` is required, so that nobody buys a commitment by accident:

| Value            | What you buy                                        |
| :--------------- | :-------------------------------------------------- |
| `"NoCommitment"` | You pay by the hour, and can destroy it at any time |
| `"OneMonth"`     | You pay for a month, and **can't end it early**     |
| `"SixMonths"`    | You pay for six months, and **can't end it early**  |

**Every stage buys its own throughput.** If you commit in production, use `"NoCommitment"` in the other stages, or don't declare the resource there.

The output `CommitmentExpirationTime` is the end of the commitment. Destroy fails before then, and so does a deploy after you remove the resource from your code. Keep it in your code until that day.

- **What can change** – `ProvisionedModelName` and `Tags`. `ModelId` can change only if it is a custom model. `ModelUnits` and `CommitmentDuration` can't change, because a replacement would buy the capacity again. Deploy doesn't compare those two with AWS.
- **`ModelId`** – The ID or ARN of a foundation model, or the ARN of a custom model. The name of a custom model doesn't work here.
- **Quotas** – A new account can have a quota of zero model units. Ask AWS Support for more first.
- **Interrupted deploys** – If deploy loses the answer of AWS, you could already be paying. The next deploy finds the name and refuses to buy again, but it can't take over the first purchase. Without a commitment, delete it in Bedrock and deploy again. With one, remove the resource from your code, and use the ARN that Bedrock shows.

Use the output `ProvisionedModelArn` as the model ID in your code.

## Prompt router

A prompt router sends each prompt to the cheaper of two models, unless the other one would give a much better answer:

```ts [infra/summaries.ts]
import { BedrockPromptRouter } from "@notation/aws/resources/bedrock";

const model = (id: string) => ({
  modelArn: `arn:aws:bedrock:eu-west-1::foundation-model/${id}`,
});

export const router = new BedrockPromptRouter("summaries:router", {
  config: {
    PromptRouterName: "shop-summaries",
    Models: [model("amazon.nova-lite-v1:0"), model("amazon.nova-pro-v1:0")],
    FallbackModel: model("amazon.nova-lite-v1:0"),
    RoutingCriteria: { responseQualityDifference: 10 },
  },
});
```

`Models` needs exactly two models of the same family, and `FallbackModel` is one of them. Bedrock uses the fallback unless the other model is better by more than `responseQualityDifference`. Use the output `PromptRouterArn` as the model ID in your code.

**Only `Tags` can change.** For other models, declare a router with a new ID and name, move your app to it, then remove the old one. Deploy doesn't notice if the live router differs from your code.

## Guardrail

A guardrail checks prompts and answers, and blocks or masks what you don't want:

```ts [infra/support.ts]
import { BedrockGuardrail } from "@notation/aws/resources/bedrock";

export const safety = new BedrockGuardrail("safety", {
  config: {
    Name: "shop-support",
    BlockedInputMessaging: "Sorry, I can't help with that.",
    BlockedOutputsMessaging: "Sorry, I can't answer that.",
    ContentPolicyConfig: {
      filtersConfig: [
        { type: "HATE", inputStrength: "HIGH", outputStrength: "HIGH" },
        {
          type: "PROMPT_ATTACK",
          inputStrength: "HIGH",
          outputStrength: "NONE",
        },
      ],
    },
    SensitiveInformationPolicyConfig: {
      piiEntitiesConfig: [{ type: "EMAIL", action: "ANONYMIZE" }],
    },
  },
});
```

These are the policies. Set at least one:

| Parameter                          | What it checks                                                                         |
| :--------------------------------- | :------------------------------------------------------------------------------------- |
| `ContentPolicyConfig`              | Harmful content, and attacks on the prompt                                             |
| `TopicPolicyConfig`                | Topics that you describe in words                                                      |
| `WordPolicyConfig`                 | Words that you list, and profanity                                                     |
| `SensitiveInformationPolicyConfig` | Personal data, and your own regular expressions                                        |
| `ContextualGroundingPolicyConfig`  | Whether an answer follows from its source and fits the question                        |
| `AutomatedReasoningPolicyConfig`   | Whether an answer follows an [Automated Reasoning policy](#automated-reasoning-policy) |

**Deploy changes the working draft, whose version is `"DRAFT"`.** An app that uses the draft gets every change at once. Give production a [version](#guardrail-version) instead.

- **Changes outside deploy** – Deploy restores a policy of your code that someone changed or turned off. It keeps a policy that only exists in Bedrock, but the plan doesn't show it.
- **Removing a policy** – Deploy updates the guardrail without it, then checks that it is gone. AWS doesn't document this case, so deploy fails if Bedrock kept the policy.
- **Encryption** – `KmsKeyId` must be the ARN of a key. Its ID or an alias doesn't work here.
- **Secrets** – State keeps the whole configuration. Never list a real password or key in `WordPolicyConfig`, in a topic or in a regular expression.

**Destroying a guardrail deletes all its versions**, also those that Notation didn't make. Remove it from your agents and apps first.

## Guardrail version

A version is a copy of the draft that never changes:

```ts [infra/support.ts]
import { BedrockGuardrailVersion } from "@notation/aws/resources/bedrock";

export const safetyV1 = new BedrockGuardrailVersion("safety:1", {
  config: {
    GuardrailId: safety.outputRef("GuardrailId"),
    Description: "First release",
  },
});
```

The output `Version` is the number that Bedrock assigns. Your app sends it with `GuardrailId`.

**Deploy doesn't make another version when the guardrail changes.** After a change, declare a second version with a new resource ID, such as `"safety:2"`, and move your app to it. A guardrail can have 20 versions. If you remove a version from your code, deploy deletes it, and apps that still use it lose their guardrail.

If deploy loses the answer of AWS, the next deploy makes another version. Delete the extra one in Bedrock.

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

## Resource policy

A resource policy lets other AWS accounts use a guardrail, a guardrail profile, a custom model or a knowledge base:

```ts [infra/support.ts]
import { BedrockResourcePolicy } from "@notation/aws/resources/bedrock";

const guardrailArn =
  "arn:aws:bedrock:eu-west-1:111122223333:guardrail/abc123def456";

export const sharing = new BedrockResourcePolicy("safety:sharing", {
  config: {
    ResourceArn: guardrailArn,
    ResourcePolicy: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::444455556666:root" },
          Action: "bedrock:ApplyGuardrail",
          Resource: guardrailArn,
        },
      ],
    },
  },
});
```

**Name the accounts in `Principal`.** With `"*"`, the policy is for everyone, unless a `Condition` limits it.

Bedrock keeps one policy for each resource, and `ResourcePolicy` is all of it. Deploy removes statements that someone else added. It refuses to create a policy where one exists, but it overwrites one that someone writes at the same moment. After a destroy, other accounts lose their access.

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

| Resource                   | Permissions                                                                                                                                                                                                                                           |
| :------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inference profile          | `CreateInferenceProfile`, `GetInferenceProfile`, `DeleteInferenceProfile`, `ListTagsForResource`, `TagResource` and `UntagResource` of `bedrock`                                                                                                      |
| Custom model               | `CreateCustomModel`, `GetCustomModel`, `DeleteCustomModel`, `ListTagsForResource`, `TagResource` and `UntagResource` of `bedrock`, and `iam:PassRole` for `RoleArn`                                                                                   |
| Marketplace model endpoint | `CreateMarketplaceModelEndpoint`, `GetMarketplaceModelEndpoint`, `UpdateMarketplaceModelEndpoint` and `DeleteMarketplaceModelEndpoint` of `bedrock`, and `iam:PassRole` for `executionRole`                                                           |
| Imported model             | `CreateModelImportJob`, `GetModelImportJob`, `ListModelImportJobs`, `GetImportedModel`, `ListImportedModels`, `DeleteImportedModel`, `ListTagsForResource`, `TagResource` and `UntagResource` of `bedrock`, and `iam:PassRole` for `RoleArn`          |
| Custom model deployment    | `CreateCustomModelDeployment`, `GetCustomModelDeployment`, `ListCustomModelDeployments`, `UpdateCustomModelDeployment`, `DeleteCustomModelDeployment`, `ListTagsForResource`, `TagResource` and `UntagResource` of `bedrock`                          |
| Provisioned throughput     | `CreateProvisionedModelThroughput`, `GetProvisionedModelThroughput`, `ListProvisionedModelThroughputs`, `UpdateProvisionedModelThroughput`, `DeleteProvisionedModelThroughput`, `ListTagsForResource`, `TagResource` and `UntagResource` of `bedrock` |
| Prompt router              | `CreatePromptRouter`, `GetPromptRouter`, `DeletePromptRouter`, `ListTagsForResource`, `TagResource` and `UntagResource` of `bedrock`                                                                                                                  |
| Guardrail                  | `CreateGuardrail`, `GetGuardrail`, `ListGuardrails`, `UpdateGuardrail`, `DeleteGuardrail`, `ListTagsForResource`, `TagResource` and `UntagResource` of `bedrock`                                                                                      |
| Guardrail version          | `CreateGuardrailVersion`, `GetGuardrail` and `DeleteGuardrail` of `bedrock`                                                                                                                                                                           |
| Automated Reasoning policy | `CreateAutomatedReasoningPolicy`, `GetAutomatedReasoningPolicy`, `UpdateAutomatedReasoningPolicy`, `DeleteAutomatedReasoningPolicy`, `ListTagsForResource`, `TagResource` and `UntagResource` of `bedrock`                                            |
| Resource policy            | `PutResourcePolicy`, `GetResourcePolicy` and `DeleteResourcePolicy` of `bedrock`                                                                                                                                                                      |
| Agent                      | `CreateAgent`, `GetAgent`, `UpdateAgent` and `DeleteAgent` of `bedrock`, and `iam:PassRole` for its role                                                                                                                                              |
| Action group               | `CreateAgentActionGroup`, `GetAgentActionGroup`, `UpdateAgentActionGroup` and `DeleteAgentActionGroup` of `bedrock`                                                                                                                                   |
| Agent alias                | `CreateAgentAlias`, `GetAgentAlias`, `UpdateAgentAlias` and `DeleteAgentAlias` of `bedrock`                                                                                                                                                           |
| Knowledge base             | `CreateKnowledgeBase`, `GetKnowledgeBase`, `UpdateKnowledgeBase` and `DeleteKnowledgeBase` of `bedrock`, and `iam:PassRole` for its role. A store outside AWS also needs `bedrock:AssociateThirdPartyKnowledgeBase`                                   |
| Data source                | `CreateDataSource`, `GetDataSource`, `UpdateDataSource` and `DeleteDataSource` of `bedrock`                                                                                                                                                           |
| Retrieval instruction      | `CreateRetrievalInstruction`, `GetRetrievalInstruction`, `UpdateRetrievalInstruction` and `DeleteRetrievalInstruction` of `bedrock`                                                                                                                   |
| Prompt                     | `CreatePrompt`, `GetPrompt`, `UpdatePrompt` and `DeletePrompt` of `bedrock`                                                                                                                                                                           |
| Flow                       | `CreateFlow`, `GetFlow`, `UpdateFlow` and `DeleteFlow` of `bedrock`, and `iam:PassRole` for its role                                                                                                                                                  |
| Flow version               | `CreateFlowVersion`, `GetFlowVersion` and `DeleteFlowVersion` of `bedrock`                                                                                                                                                                            |
| Flow alias                 | `CreateFlowAlias`, `GetFlowAlias`, `UpdateFlowAlias` and `DeleteFlowAlias` of `bedrock`                                                                                                                                                               |

Resources with `Tags` also need `ListTagsForResource`, `TagResource` and `UntagResource` of `bedrock`. Action groups, data sources, resource policies and the versions of flows and guardrails have no tags.
