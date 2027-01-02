# AWS User Notifications

AWS User Notifications collects messages from AWS services in one place. A notification hub is a region in which AWS stores and processes them. A notification configuration groups event rules, which choose the events, and channels, which receive the messages.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                               | Manages                            | Status       |
| :-------------------------------------------------- | :--------------------------------- | :----------- |
| [`NotificationsNotificationHub`](#notification-hub) | A region that stores notifications | **Untested** |
| [`NotificationsNotificationConfiguration`](#notification-configuration) | A group of event rules and channels | **Untested** |
| [`NotificationsEventRule`](#event-rule) | The events that create a notification | **Untested** |
| [`NotificationsChannel`](#channel) | The link between a configuration and a receiver | **Untested** |

User Notifications is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-notifications")
```

Import the classes from the path of the service, `@notation/aws/resources/notifications`.

## Notification hub

```ts [infra/notifications.ts]
import { NotificationsNotificationHub } from "@notation/aws/resources/notifications";

export const ireland = new NotificationsNotificationHub("ireland", {
  config: { NotificationHubRegion: "eu-west-1" },
});
```

**A hub belongs to the whole account.** An account can have 3 hubs, and only one for each region. Declare each hub in one app and stage only. Deploy refuses a hub that already exists. If someone else registers the same region just before deploy does, deploy takes it over.

The region is fixed. To move, declare a hub for the new region with a new ID, deploy, then remove the old one. AWS refuses to remove the last hub of an account.

**Destroying the hub hides the notifications that it stores.** They come back if you register the same region again. Deploy waits until AWS has registered or removed the hub.

Enable an opt-in region in your account before you use it.

## Notification configuration

```ts [infra/notifications.ts]
import { NotificationsNotificationConfiguration } from "@notation/aws/resources/notifications";

export const alarms = new NotificationsNotificationConfiguration("alarms", {
  config: {
    NotificationConfigurationName: "shop-alarms",
    Description: "Alarms of the shop",
    AggregationDuration: "SHORT",
  },
});
```

The account needs at least one notification hub first. `AggregationDuration` decides how long AWS waits to combine similar messages, and is `"LONG"`, `"SHORT"` or `"NONE"`. Deploy refuses to remove it once it is set.

Deploy changes every setting in place. `Tags` is an object, such as `{ team: "shop" }`, and deploy removes a tag that isn't in your code.

## Event rule

This rule creates a notification when a CloudWatch alarm goes off:

```ts [infra/notifications.ts]
import { NotificationsEventRule } from "@notation/aws/resources/notifications";

export const alarmRule = new NotificationsEventRule("alarms:rule", {
  config: {
    NotificationConfigurationArn: alarms.outputRef("Arn"),
    Source: "aws.cloudwatch",
    EventType: "CloudWatch Alarm State Change",
    EventPattern: JSON.stringify({
      detail: { state: { value: ["ALARM"] } },
    }),
    Regions: ["eu-west-1"],
  },
});
```

Deploy can change `EventPattern` and `Regions`, but refuses to remove `EventPattern`. The other parameters can't change.

**Deploy doesn't wait until the rule is active**, and doesn't notice if AWS can't activate it in a region. Check its status in AWS. AWS refuses changes while it still sets up the rule, so run deploy again later if that happens.

## Channel

```ts [infra/notifications.ts]
import { NotificationsChannel } from "@notation/aws/resources/notifications";

export const chat = new NotificationsChannel("alarms:chat", {
  config: {
    NotificationConfigurationArn: alarms.outputRef("Arn"),
    ChannelArn:
      "arn:aws:chatbot::123456789012:chat-configuration/slack-channel/shop-alarms",
  },
});
```

`ChannelArn` is the ARN of a chat channel of Amazon Q Developer, a device with the AWS Console Mobile Application, or an email contact of User Notifications. None of the parameters can change. Destroying the resource stops the messages to this channel, and keeps the channel itself.

Deploy refuses a link that already exists. If someone else creates the same link just before deploy does, deploy can take it over.

## Permissions

| Resource | Permissions of `notifications` |
| :--- | :--- |
| Notification hub | `RegisterNotificationHub`, `ListNotificationHubs`, `DeregisterNotificationHub` |
| Notification configuration | `CreateNotificationConfiguration`, `GetNotificationConfiguration`, `UpdateNotificationConfiguration`, `DeleteNotificationConfiguration`, `ListTagsForResource`, `TagResource`, `UntagResource` |
| Event rule | `CreateEventRule`, `GetEventRule`, `UpdateEventRule`, `DeleteEventRule` |
| Channel | `AssociateChannel`, `ListChannels`, `DisassociateChannel` |
