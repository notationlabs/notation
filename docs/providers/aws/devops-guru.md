# Amazon DevOps Guru

Amazon DevOps Guru looks for unusual behaviour in your AWS resources. It calls each problem that it finds an insight.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                                    | Manages                             | Status       |
| :------------------------------------------------------- | :---------------------------------- | :----------- |
| [`DevOpsGuruNotificationChannel`](#notification-channel) | An SNS topic that gets the insights | **Untested** |

DevOps Guru is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-devops-guru")
```

Import the class from the path of the service, `@notation/aws/resources/devops-guru`.

## Notification channel

This sends new insights of high severity to an SNS topic:

```ts [infra/alerts.ts]
import { DevOpsGuruNotificationChannel } from "@notation/aws/resources/devops-guru";

export const insights = new DevOpsGuruNotificationChannel("insights", {
  config: {
    Config: {
      Sns: { TopicArn: "arn:aws:sns:eu-west-1:123456789012:alerts" },
      Filters: {
        Severities: ["HIGH"],
        MessageTypes: ["NEW_INSIGHT", "SEVERITY_UPGRADED"],
      },
    },
  },
});
```

DevOps Guru adds the permission to publish to a topic of the same account. For a topic of another account, or a topic with your own KMS key, give DevOps Guru access yourself. An account can have 2 channels in a region.

**A channel can't change.** To use another topic or filter, declare a channel with another ID and remove the old one. After a destroy, DevOps Guru stops sending messages to the topic. The topic and the insights stay.

## Permissions

Deploy needs `AddNotificationChannel`, `ListNotificationChannels` and `RemoveNotificationChannel` of `devops-guru`.
