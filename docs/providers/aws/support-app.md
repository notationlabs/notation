# AWS Support App in Slack

The AWS Support App lets you manage support cases from Slack. A workspace configuration connects a Slack workspace to your AWS account, and a channel configuration connects one of its channels.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                     | Manages                                    | Status       |
| :------------------------------------------------------------------------ | :----------------------------------------- | :----------- |
| [`SupportAppSlackWorkspaceConfiguration`](#slack-workspace-configuration) | A Slack workspace that the account can use | **Untested** |
| [`SupportAppSlackChannelConfiguration`](#slack-channel-configuration)     | A Slack channel for support cases          | **Untested** |

The Support App is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-support-app")
```

Import the classes from the path of the service, `@notation/aws/resources/support-app`.

## Slack workspace configuration

```ts [infra/support.ts]
import { SupportAppSlackWorkspaceConfiguration } from "@notation/aws/resources/support-app";

export const slack = new SupportAppSlackWorkspaceConfiguration("slack", {
  config: { TeamId: "T012ABCDEFG" },
});
```

**Use this in a member account of an organization.** The management account must first authorize the workspace in the AWS Support Center, and register it for the organization. Its own configuration probably exists from then on, and deploy refuses one that already exists.

`TeamId` is the ID of the workspace in Slack, and is fixed. To change it, declare another configuration with a new ID, then remove the old one. An account can have 5 workspaces. If someone else registers the same workspace just before deploy does, deploy takes it over.

Before you destroy the configuration, delete the account's channel configurations for the workspace. Deploy does this in the right order if they take `TeamId` from `slack.outputRef("TeamId")`, as below. AWS refuses the delete while a live chat is open. The Slack workspace itself stays.

## Slack channel configuration

First invite the AWS Support App to the channel. This then lets the channel manage support cases, and tells it about new and resolved ones:

```ts [infra/support.ts]
import { SupportAppSlackChannelConfiguration } from "@notation/aws/resources/support-app";

export const support = new SupportAppSlackChannelConfiguration("support", {
  config: {
    TeamId: slack.outputRef("TeamId"),
    ChannelId: "C012ABCDEFG",
    ChannelRoleArn: "arn:aws:iam::111122223333:role/support-app",
    NotifyOnCaseSeverity: "high",
    NotifyOnCreateOrReopenCase: true,
    NotifyOnResolveCase: true,
  },
});
```

**Everyone in the channel can use the permissions of `ChannelRoleArn`** through the Support App. The role must trust `supportapp.amazonaws.com`.

| Parameter                         | Description                                                                                           |
| :-------------------------------- | :---------------------------------------------------------------------------------------------------- |
| `NotifyOnCaseSeverity`            | `"all"`, `"none"`, or `"high"` for cases in which a production system is impaired, or worse. Required |
| `NotifyOnCreateOrReopenCase`      | Whether to report new and reopened cases. `false` by default                                          |
| `NotifyOnAddCorrespondenceToCase` | Whether to report new messages in a case. `false` by default                                          |
| `NotifyOnResolveCase`             | Whether to report resolved cases. `false` by default                                                  |
| `ChannelName`                     | A name for the configuration in AWS. It can differ from the name in Slack                             |

With `"all"` or `"high"`, at least one of the three switches must be `true`. With `"none"`, all of them must be `false`.

`TeamId` and `ChannelId` are fixed. To change one, declare another configuration with a new ID, then remove the old one. Deploy refuses to remove `ChannelName`, because it isn't known what AWS does then. It also refuses a configuration that already exists.

An account can have 20 channels. If several workspaces share a channel, an account can use it only from the workspace that configured it first.

**Destroying the configuration disconnects the channel from the account.** The Slack channel and the role stay. AWS refuses the delete while the channel has a live chat.

## Permissions

| Resource  | Permissions of `supportapp`                                                                                                               |
| :-------- | :---------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace | `RegisterSlackWorkspaceForOrganization`, `ListSlackWorkspaceConfigurations`, `DeleteSlackWorkspaceConfiguration`                          |
| Channel   | `CreateSlackChannelConfiguration`, `ListSlackChannelConfigurations`, `UpdateSlackChannelConfiguration`, `DeleteSlackChannelConfiguration` |

A channel also needs `iam:PassRole` for its role.
