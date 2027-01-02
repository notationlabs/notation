# AWS Support App in Slack

The AWS Support App lets you manage support cases from Slack. A workspace configuration connects a Slack workspace to your AWS account.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                                                     | Manages                                    | Status       |
| :------------------------------------------------------------------------ | :----------------------------------------- | :----------- |
| [`SupportAppSlackWorkspaceConfiguration`](#slack-workspace-configuration) | A Slack workspace that the account can use | **Untested** |

The Support App is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-support-app")
```

Import the class from the path of the service, `@notation/aws/resources/support-app`.

Notation has no resource for the channels of the Support App. Add them in the AWS Support Center.

## Slack workspace configuration

```ts [infra/support.ts]
import { SupportAppSlackWorkspaceConfiguration } from "@notation/aws/resources/support-app";

export const slack = new SupportAppSlackWorkspaceConfiguration("slack", {
  config: { TeamId: "T012ABCDEFG" },
});
```

**Use this in a member account of an organization.** The management account must first authorize the workspace in the AWS Support Center, and register it for the organization. Its own configuration probably exists from then on, and deploy refuses one that already exists.

`TeamId` is the ID of the workspace in Slack, and is fixed. To change it, declare another configuration with a new ID, then remove the old one. An account can have 5 workspaces. If someone else registers the same workspace just before deploy does, deploy takes it over.

Before you destroy the configuration, delete the account's channels for the workspace. AWS refuses the delete while a live chat is open. The Slack workspace itself stays.

## Permissions

Deploy needs `supportapp:RegisterSlackWorkspaceForOrganization`, `supportapp:ListSlackWorkspaceConfigurations` and `supportapp:DeleteSlackWorkspaceConfiguration`.
