# AWS CodeStar Notifications

A notification rule sends events of a CodeBuild project, a CodeCommit repository, a CodeDeploy application or a CodePipeline pipeline to an SNS topic or a chat.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`CodestarNotificationsNotificationRule`](#notification-rule) | The events that AWS sends, and where they go | **Untested** |

CodeStar Notifications is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-codestar-notifications")
```

Import the class from the path of the service, `@notation/aws/resources/codestar-notifications`.

## Notification rule

```ts [infra/notifications.ts]
import { CodestarNotificationsNotificationRule } from "@notation/aws/resources/codestar-notifications";

export const failures = new CodestarNotificationsNotificationRule(
  "notifications:failures",
  {
    config: {
      Name: "shop-pipeline-failures",
      Resource: "arn:aws:codepipeline:eu-west-1:123456789012:shop",
      EventTypeIds: ["codepipeline-pipeline-pipeline-execution-failed"],
      DetailType: "BASIC",
      Targets: [
        {
          TargetType: "SNS",
          TargetAddress: "arn:aws:sns:eu-west-1:123456789012:alerts",
        },
      ],
    },
  },
);
```

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. 1 to 64 letters, digits, spaces, `-` and `_`. Unique in the account |
| `Resource` | Required. The ARN of what to watch, in the same region. Can't change |
| `EventTypeIds` | Required. The events to send |
| `DetailType` | Required. `"BASIC"`, or `"FULL"` for more details |
| `Targets` | Required. At most 10. `TargetType` is `"SNS"`, `"AWSChatbotSlack"` or `"AWSChatbotMicrosoftTeams"` |
| `Status` | `"ENABLED"` or `"DISABLED"`. Defaults to `"ENABLED"` |
| `Tags` | An object, such as `{ team: "web" }`. Deploy removes a tag that isn't in your code |

The policy of the SNS topic must allow `codestar-notifications.amazonaws.com` to publish to it.

**Deploy can't see whether the live `EventTypeIds` differ from your code.** It sends them again whenever another setting of the rule changes.

**Deploy removes targets that aren't in your code**, such as one that someone added in the console. Declare all targets here, each with its `TargetType`.

After a delete, AWS sends no more events. The topic and the watched resource stay.

Deploy needs these permissions of `codestar-notifications`: `CreateNotificationRule`, `DescribeNotificationRule`, `UpdateNotificationRule`, `DeleteNotificationRule`, `TagResource` and `UntagResource`. The first rule of an account also needs `iam:CreateServiceLinkedRole`.
