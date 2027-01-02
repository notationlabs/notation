# Amazon Q Developer in chat applications

Amazon Q Developer in chat applications, formerly AWS Chatbot, sends AWS notifications to chat channels and runs commands from them. A custom action is a button that runs a command, and an association makes it available in a channel.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                           | Manages                             | Status       |
| :-------------------------------------------------------------- | :---------------------------------- | :----------- |
| [`ChatbotSlackChannelConfiguration`](#slack)                    | A Slack channel                     | **Untested** |
| [`ChatbotMicrosoftTeamsChannelConfiguration`](#microsoft-teams) | A Microsoft Teams channel           | **Untested** |
| [`ChatbotChimeWebhookConfiguration`](#amazon-chime)             | A webhook of Amazon Chime           | **Untested** |
| [`ChatbotCustomAction`](#custom-action)                         | A command with a button or an alias | **Untested** |
| [`ChatbotConfigurationAssociation`](#association)               | A custom action in a chat channel   | **Untested** |

The service is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-chatbot")
```

Import the classes from the path of the service, `@notation/aws/resources/chatbot`.

## Slack

First authorize your Slack workspace in the console of Amazon Q Developer, and invite Amazon Q to the channel. This then sends the messages of an SNS topic to the channel:

```ts [infra/chat.ts]
import { ChatbotSlackChannelConfiguration } from "@notation/aws/resources/chatbot";

export const ops = new ChatbotSlackChannelConfiguration("ops", {
  config: {
    ConfigurationName: "ops",
    SlackTeamId: "T0123ABCD",
    SlackChannelId: "C0123ABCD",
    SnsTopicArns: ["arn:aws:sns:eu-west-1:111122223333:alarms"],
    IamRoleArn: "arn:aws:iam::111122223333:role/chat",
    GuardrailPolicyArns: ["arn:aws:iam::aws:policy/ReadOnlyAccess"],
  },
});
```

`GuardrailPolicyArns` limits what anyone can do from the channel, whatever their role allows. Notation requires it, because AWS would otherwise use `AdministratorAccess`.

| Optional parameter          | Description                                                                 |
| :-------------------------- | :-------------------------------------------------------------------------- |
| `SnsTopicArns`              | The topics whose messages go to the channel. They can be in several regions |
| `LoggingLevel`              | `"ERROR"`, `"INFO"` or `"NONE"`                                             |
| `UserAuthorizationRequired` | Whether each person needs a role of their own                               |
| `SlackChannelName`          | The name of the channel                                                     |
| `Tags`                      | Tags of the configuration                                                   |

`ConfigurationName` and `SlackTeamId` can't change. Deploy refuses to remove an optional parameter other than `Tags`, because it isn't known what AWS does then. Set another value instead. Deploy fails if the name already exists in the account.

**Destroying the configuration stops the notifications to the channel.** The topics and the role stay.

## Microsoft Teams

Authorize the team in the console first. Private channels don't work.

```ts [infra/chat.ts]
import { ChatbotMicrosoftTeamsChannelConfiguration } from "@notation/aws/resources/chatbot";

export const support = new ChatbotMicrosoftTeamsChannelConfiguration(
  "support",
  {
    config: {
      ConfigurationName: "support",
      TenantId: "11111111-2222-3333-4444-555555555555",
      TeamId: "66666666-7777-8888-9999-000000000000",
      ChannelId: "19%3ab1c2d3%40thread.tacv2",
      IamRoleArn: "arn:aws:iam::111122223333:role/chat",
      GuardrailPolicyArns: ["arn:aws:iam::aws:policy/ReadOnlyAccess"],
    },
  },
);
```

It works like the [Slack configuration](#slack), with `ChannelName` instead of `SlackChannelName`. `ConfigurationName`, `TenantId`, `TeamId` and `TeamName` can't change.

## Amazon Chime

**AWS ended support for Amazon Chime on 20 February 2026**, so use this class only for a configuration that you still need. It takes `ConfigurationName`, `WebhookDescription`, `WebhookUrl`, `SnsTopicArns`, `IamRoleArn`, `LoggingLevel` and `Tags`. Only the name can't change.

Anyone with `WebhookUrl` can post to the chat room. Plans and logs hide it, but state stores a URL that you write as plain text, so pass it from a [credential source](../../core/secrets.md#external-sources). Deploy can't see whether someone else changed the URL.

## Custom action

```ts [infra/chat.ts]
import { ChatbotCustomAction } from "@notation/aws/resources/chatbot";

export const restartWeb = new ChatbotCustomAction("restart-web", {
  config: {
    ActionName: "restart-web",
    AliasName: "restart-web",
    Definition: {
      CommandText: "lambda invoke --function-name restart-web",
    },
  },
});
```

People run the action with its alias, or with a button if `Attachments` adds it to notifications. It uses the permissions of the channel, and works in Slack and Microsoft Teams. Add it to a channel with an [association](#association).

State stores the command as plain text, so don't put a secret in it. `ActionName` can't change, and deploy refuses to remove `AliasName` or `Attachments`.

## Association

```ts [infra/chat.ts]
import { ChatbotConfigurationAssociation } from "@notation/aws/resources/chatbot";

export const restart = new ChatbotConfigurationAssociation("restart", {
  config: {
    ChatConfiguration: ops.outputRef("ChatConfigurationArn"),
    Resource: restartWeb.outputRef("CustomActionArn"),
  },
});
```

Both ARNs are fixed. To change one, declare another association with a new ID, then remove the old one.

Deploy refuses an association that already exists. If someone else creates the same one just before deploy does, deploy takes it over.

**Destroying the association removes the action from the channel.** It keeps the action and the channel configuration.

## Permissions

| Resource        | Permissions of `chatbot`                                                                                                                                                    |
| :-------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Slack           | `CreateSlackChannelConfiguration`, `DescribeSlackChannelConfigurations`, `UpdateSlackChannelConfiguration`, `DeleteSlackChannelConfiguration`                               |
| Microsoft Teams | `CreateMicrosoftTeamsChannelConfiguration`, `GetMicrosoftTeamsChannelConfiguration`, `UpdateMicrosoftTeamsChannelConfiguration`, `DeleteMicrosoftTeamsChannelConfiguration` |
| Amazon Chime    | `CreateChimeWebhookConfiguration`, `DescribeChimeWebhookConfigurations`, `UpdateChimeWebhookConfiguration`, `DeleteChimeWebhookConfiguration`                               |
| Custom action   | `CreateCustomAction`, `GetCustomAction`, `UpdateCustomAction`, `DeleteCustomAction`                                                                                         |
| Association     | `AssociateToConfiguration`, `ListAssociations`, `DisassociateFromConfiguration`                                                                                             |

All except an association also need `TagResource` and `UntagResource`. The Slack, Teams and Chime configurations need `iam:PassRole` for their role.
