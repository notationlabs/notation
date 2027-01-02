# AWS User Notifications

AWS User Notifications collects messages from AWS services in one place. A notification hub is a region in which AWS stores and processes them.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                               | Manages                            | Status       |
| :-------------------------------------------------- | :--------------------------------- | :----------- |
| [`NotificationsNotificationHub`](#notification-hub) | A region that stores notifications | **Untested** |

User Notifications is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-notifications")
```

Import the class from the path of the service, `@notation/aws/resources/notifications`.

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

## Permissions

Deploy needs `notifications:RegisterNotificationHub`, `notifications:ListNotificationHubs` and `notifications:DeregisterNotificationHub`.
