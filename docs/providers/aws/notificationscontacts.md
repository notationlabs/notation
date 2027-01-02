# AWS User Notifications contacts

AWS User Notifications sends messages about your account. An email contact is an address that can get them.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                                 | Manages                            | Status       |
| :---------------------------------------------------- | :--------------------------------- | :----------- |
| [`NotificationsContactsEmailContact`](#email-contact) | An email address for notifications | **Untested** |

User Notifications contacts is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-notificationscontacts")
```

Import the class from the path of the service, `@notation/aws/resources/notificationscontacts`.

## Email contact

This adds the address of a team:

```ts [infra/alerts.ts]
import { NotificationsContactsEmailContact } from "@notation/aws/resources/notificationscontacts";

export const oncall = new NotificationsContactsEmailContact("oncall", {
  config: {
    EmailContactName: "on-call",
    EmailAddress: "oncall@example.com",
  },
});
```

**The contact only works after someone activates it** with the code that AWS sends to the address. Deploy doesn't wait for that. Then connect the contact to a [notification configuration](./notifications.md), with its output `Arn`.

- Only `Tags` can change. For another address, declare a contact with another ID and remove the old one.
- Notation treats `EmailAddress` as a secret, so it doesn't store the address as plain text or show it in a plan.
- Contacts belong to the whole account, and not to one region.
- After a destroy, the address gets no more notifications.

## Permissions

Deploy needs `CreateEmailContact`, `GetEmailContact`, `DeleteEmailContact`, `ListTagsForResource`, `TagResource` and `UntagResource` of `notifications-contacts`.
