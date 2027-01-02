# Amazon Q Developer in chat applications

Amazon Q Developer in chat applications, formerly AWS Chatbot, sends AWS notifications to chat channels and runs commands from them. A custom action is a button that runs a command, and an association makes it available in a channel.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                             | Manages                           | Status       |
| :------------------------------------------------ | :-------------------------------- | :----------- |
| [`ChatbotConfigurationAssociation`](#association) | A custom action in a chat channel | **Untested** |

The service is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-chatbot")
```

Import the class from the path of the service, `@notation/aws/resources/chatbot`.

Notation has no resource for channel configurations or custom actions. Create them outside Notation and pass their ARNs.

## Association

```ts [infra/chat.ts]
import { ChatbotConfigurationAssociation } from "@notation/aws/resources/chatbot";

export const restart = new ChatbotConfigurationAssociation("restart", {
  config: {
    ChatConfiguration:
      "arn:aws:chatbot::111122223333:chat-configuration/slack-channel/ops",
    Resource: "arn:aws:chatbot::111122223333:custom-action/restart-web",
  },
});
```

Both ARNs are fixed. To change one, declare another association with a new ID, then remove the old one.

Deploy refuses an association that already exists. If someone else creates the same one just before deploy does, deploy takes it over.

**Destroying the association removes the action from the channel.** It keeps the action and the channel configuration.

## Permissions

Deploy needs `chatbot:AssociateToConfiguration`, `chatbot:ListAssociations` and `chatbot:DisassociateFromConfiguration`.
