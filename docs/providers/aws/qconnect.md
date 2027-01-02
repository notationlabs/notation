# Amazon Q in Connect

Amazon Q in Connect is an assistant for the agents of an [Amazon Connect](./connect.md) contact center. These resources create the assistant, decide how it answers, and link it to what it knows.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                    | Manages                                      | Status       |
| :------------------------------------------------------- | :------------------------------------------- | :----------- |
| [`QConnectAssistant`](#assistant)                        | An assistant                                 | **Untested** |
| [`QConnectAIPrompt`](#ai-prompt)                         | What a model is told to do                   | **Untested** |
| [`QConnectAIGuardrail`](#ai-guardrail)                   | What an assistant must not say or answer     | **Untested** |
| [`QConnectAIAgent`](#ai-agent)                           | The prompts and guardrail for one task       | **Untested** |
| [`QConnectQuickResponse`](#quick-response)               | A prepared reply for agents                  | **Untested** |
| [`QConnectAssistantAssociation`](#assistant-association) | The knowledge base of an assistant           | **Untested** |
| [`QConnectContentAssociation`](#content-association)     | The step-by-step guide of a piece of content | **Untested** |
| [`QConnectAIPromptVersion`](#versions)                   | A snapshot of an AI prompt                   | **Untested** |
| [`QConnectAIGuardrailVersion`](#versions)                | A snapshot of an AI guardrail                | **Untested** |
| [`QConnectAIAgentVersion`](#versions)                    | A snapshot of an AI agent                    | **Untested** |

Amazon Q in Connect is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-qconnect")
```

Import the classes from the path of the service, `@notation/aws/resources/qconnect`. Notation has no resources for knowledge bases and their content, so create them outside Notation and use their IDs in your code.

`Tags` is an object, such as `{ team: "support" }`. Deploy removes a tag that isn't in your code. Versions have no tags.

## Assistant

```ts [infra/assistant.ts]
import { deployment } from "@notation/core";
import { QConnectAssistant } from "@notation/aws/resources/qconnect";

const { app, stage } = deployment();

export const assistant = new QConnectAssistant("assistant", {
  config: { AssistantName: `${app}-${stage}`, Type: "AGENT" },
});
```

Only `Tags` can change. `ServerSideEncryptionConfiguration` can encrypt the data with your own KMS key. Connect the assistant to a Connect instance, and choose its default AI agents, outside Notation.

**Destroy deletes the assistant.** Treat its AI agents, prompts, guardrails and sessions as lost too, because AWS doesn't document what happens to them.

## AI prompt

```ts [infra/assistant.ts]
import { QConnectAIPrompt } from "@notation/aws/resources/qconnect";

const template = `
anthropic_version: bedrock-2023-05-31
system: You help the agents of a shoe shop. Answer in two sentences.
messages:
  - role: user
    content: "{{$.contentExcerpt}} {{$.query}}"
`;

export const answers = new QConnectAIPrompt("assistant:answers", {
  config: {
    AssistantId: assistant.outputRef("AssistantId"),
    AIPromptName: "answers",
    Type: "ANSWER_GENERATION",
    TemplateType: "TEXT",
    TemplateConfiguration: {
      textFullAIPromptEditTemplateConfiguration: { text: template },
    },
    ModelId: "anthropic.claude-3-haiku-20240307-v1:0",
    ApiFormat: "MESSAGES",
    VisibilityStatus: "PUBLISHED",
  },
});
```

The models depend on the region. The assistant, the name, `Type`, `TemplateType` and `ApiFormat` can't change. Deploy refuses to remove `Description` and `InferenceConfiguration` once they are set.

Destroy deletes the prompt. First check that no AI agent uses it.

## AI guardrail

This guardrail blocks questions about medical advice:

```ts [infra/assistant.ts]
import { QConnectAIGuardrail } from "@notation/aws/resources/qconnect";

export const guardrail = new QConnectAIGuardrail("assistant:guardrail", {
  config: {
    AssistantId: assistant.outputRef("AssistantId"),
    AIGuardrailName: "no-medical-advice",
    BlockedInputMessaging: "I can't help with that.",
    BlockedOutputsMessaging: "I can't help with that.",
    VisibilityStatus: "PUBLISHED",
    TopicPolicyConfig: {
      topicsConfig: [
        {
          name: "Medical advice",
          definition: "Advice about injuries, pain or treatments.",
          type: "DENY",
        },
      ],
    },
  },
});
```

The assistant and the name can't change. Deploy refuses to remove a policy once it is set, because AWS doesn't say whether it would stop working.

Destroy deletes the guardrail. First check that no AI agent uses it, because that agent would lose its protection.

## AI agent

An AI agent uses published versions of a prompt and a guardrail. Write a version as the ID, a colon and the number:

```ts [infra/assistant.ts]
import { QConnectAIAgent } from "@notation/aws/resources/qconnect";

export const search = new QConnectAIAgent("assistant:search", {
  config: {
    AssistantId: assistant.outputRef("AssistantId"),
    AIAgentName: "search",
    Type: "MANUAL_SEARCH",
    Configuration: {
      manualSearchAIAgentConfiguration: {
        answerGenerationAIPromptId: "5f607182-93a4-b5c6-d7e8-f90a1b2c3d4e:1",
      },
    },
    VisibilityStatus: "PUBLISHED",
  },
});
```

`Configuration`, `VisibilityStatus`, `Description` and `Tags` can change. The member of `Configuration` must fit the `Type`.

**The resource doesn't support the input and output schemas of an `ORCHESTRATION` agent or its tools.** Deploy refuses `inputSchema`, `outputSchema`, `inputSchemas` and `outputSchemas`. An update might remove the ones that you set outside Notation, so manage such an agent elsewhere.

Destroy deletes the AI agent. First check that no assistant uses it.

## Quick response

Contact center agents can search for this reply and send it:

```ts [infra/assistant.ts]
import { QConnectQuickResponse } from "@notation/aws/resources/qconnect";

export const greeting = new QConnectQuickResponse("assistant:greeting", {
  config: {
    KnowledgeBaseId: "1b2c3d4e-5f60-7182-93a4-b5c6d7e8f90a",
    QuickResponseName: "Greeting",
    Content: { content: "Hello, how can I help you?" },
    ShortcutKey: "hello",
    IsActive: true,
  },
});
```

The knowledge base must have the type `QUICK_RESPONSES`, and can't change. Deploy refuses to remove another setting once it is set.

**Deploy doesn't notice a change of `Content` outside Notation**, and overwrites it at the next update. Destroy deletes the reply, and you can't undo it.

## Assistant association

An assistant answers from one knowledge base:

```ts [infra/assistant.ts]
import { QConnectAssistantAssociation } from "@notation/aws/resources/qconnect";

export const handbook = new QConnectAssistantAssociation("assistant:handbook", {
  config: {
    AssistantId: assistant.outputRef("AssistantId"),
    AssociationType: "KNOWLEDGE_BASE",
    Association: { knowledgeBaseId: "1b2c3d4e-5f60-7182-93a4-b5c6d7e8f90a" },
  },
});
```

An assistant can have only one association. To use another knowledge base, destroy the association and declare a new one. The assistant has no knowledge base until then. Only `Tags` can change.

## Content association

This shows a step-by-step guide, which is a Connect flow, next to a piece of content:

```ts [infra/assistant.ts]
import { QConnectContentAssociation } from "@notation/aws/resources/qconnect";

export const refundGuide = new QConnectContentAssociation(
  "assistant:refund-guide",
  {
    config: {
      KnowledgeBaseId: "1b2c3d4e-5f60-7182-93a4-b5c6d7e8f90a",
      ContentId: "2c3d4e5f-6071-8293-a4b5-c6d7e8f90a1b",
      AssociationType: "AMAZON_CONNECT_GUIDE",
      Association: {
        amazonConnectGuideAssociation: {
          flowId:
            "arn:aws:connect:eu-west-1:123456789012:instance/3d4e5f60-7182-93a4-b5c6-d7e8f90a1b2c/contact-flow/4e5f6071-8293-a4b5-c6d7-e8f90a1b2c3d",
        },
      },
    },
  },
);
```

A piece of content can have only one guide, but several can share the same guide. Only `Tags` can change.

## Versions

A version is a copy of a prompt, a guardrail or an AI agent that can't change. You can keep working on the original while the assistant uses the version:

```ts [infra/assistant.ts]
import { QConnectAIPromptVersion } from "@notation/aws/resources/qconnect";

export const answersV1 = new QConnectAIPromptVersion("assistant:answers-v1", {
  config: {
    AssistantId: assistant.outputRef("AssistantId"),
    AiPromptId: answers.outputRef("AiPromptId"),
  },
});
```

`QConnectAIGuardrailVersion` takes `AiGuardrailId`, and `QConnectAIAgentVersion` takes `AiAgentId`. Use the plain IDs, because deploy refuses an ARN or an ID with a version at the end.

Deploy makes the version once, and the output `VersionNumber` has its number. **Deploy doesn't make a new version when the original changes.** For that, declare another version with another ID, such as `assistant:answers-v2`.

Destroy deletes the copy, and you can't get it back. First check that no AI agent or assistant uses it. AWS doesn't document what happens otherwise.

## Permissions

The IAM actions have the prefix `wisdom`, the old name of the service. Deploy needs the `Create` and `Delete` actions of each class that you use, such as `wisdom:CreateAIPromptVersion`. An AI prompt, AI guardrail, AI agent or quick response also needs its `Update` action, such as `wisdom:UpdateAIPrompt`. To read anything but a version, deploy needs the `Get` action, such as `wisdom:GetAssistantAssociation`. To read a version, it needs the `List` action, such as `wisdom:ListAIPromptVersions`.

For tags, deploy needs `wisdom:TagResource` and `wisdom:UntagResource`. An association with a Bedrock knowledge base also needs `iam:PassRole` on its role.
