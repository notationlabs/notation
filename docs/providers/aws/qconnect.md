# Amazon Q in Connect

Amazon Q in Connect is an assistant for the agents of an [Amazon Connect](./connect.md) contact center. These resources link the assistant to what it knows, and keep versions of how it answers.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`QConnectAssistantAssociation`](#assistant-association) | The knowledge base of an assistant | **Untested** |
| [`QConnectContentAssociation`](#content-association) | The step-by-step guide of a piece of content | **Untested** |
| [`QConnectAIPromptVersion`](#versions) | A snapshot of an AI prompt | **Untested** |
| [`QConnectAIGuardrailVersion`](#versions) | A snapshot of an AI guardrail | **Untested** |
| [`QConnectAIAgentVersion`](#versions) | A snapshot of an AI agent | **Untested** |

Amazon Q in Connect is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-qconnect")
```

Import the classes from the path of the service, `@notation/aws/resources/qconnect`. Notation has no resources for assistants, knowledge bases, content, prompts, guardrails and AI agents, so create them outside Notation and use their IDs in your code.

## Assistant association

An assistant answers from one knowledge base:

```ts [infra/assistant.ts]
import { QConnectAssistantAssociation } from "@notation/aws/resources/qconnect";

const AssistantId = "0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9";

export const handbook = new QConnectAssistantAssociation("assistant:handbook", {
  config: {
    AssistantId,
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
    AssistantId,
    AiPromptId: "5f607182-93a4-b5c6-d7e8-f90a1b2c3d4e",
  },
});
```

`QConnectAIGuardrailVersion` takes `AiGuardrailId`, and `QConnectAIAgentVersion` takes `AiAgentId`. Use the plain IDs, because deploy refuses an ARN or an ID with a version at the end.

Deploy makes the version once, and the output `VersionNumber` has its number. **Deploy doesn't make a new version when the original changes.** For that, declare another version with another ID, such as `assistant:answers-v2`.

Destroy deletes the copy, and you can't get it back. First check that no AI agent or assistant uses it. AWS doesn't document what happens otherwise.

## Permissions

The IAM actions have the prefix `wisdom`, the old name of the service. Deploy needs the `Create` and `Delete` actions of each class that you use, such as `wisdom:CreateAIPromptVersion`. To read an association, it needs the `Get` action, such as `wisdom:GetAssistantAssociation`. To read a version, it needs the `List` action, such as `wisdom:ListAIPromptVersions`.

For the tags of an association, deploy needs `wisdom:TagResource` and `wisdom:UntagResource`. An association with a Bedrock knowledge base also needs `iam:PassRole` on its role.
