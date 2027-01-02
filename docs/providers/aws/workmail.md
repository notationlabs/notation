# Amazon WorkMail

Amazon WorkMail hosts email and calendars for an organization. These resources say who can use a mailbox, who belongs to a group, and who answers bookings of a room.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                               | Manages                                             | Status       |
| :-------------------------------------------------- | :-------------------------------------------------- | :----------- |
| [`WorkMailAccessControlRule`](#access-control-rule) | From where, and how, users can open their mailboxes | **Untested** |
| [`WorkMailGroupMembership`](#group-membership)      | A user or group in a group                          | **Untested** |
| [`WorkMailMailboxPermission`](#mailbox-permission)  | Access to the mailbox of someone else               | **Untested** |
| [`WorkMailResourceDelegate`](#resource-delegate)    | Who answers the bookings of a room or equipment     | **Untested** |

WorkMail is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-workmail")
```

Import the classes from the path of the service, `@notation/aws/resources/workmail`.

Notation has no resource for organizations, users, groups, rooms or impersonation roles. Create them outside Notation and pass their IDs.

## What the resources have in common

- **Only some parameters can change.** You can change the conditions, effect and description of an access control rule, and the values of a mailbox permission. Everything else is fixed. To change a fixed parameter, declare another resource with a new ID, then remove the old one.
- **Use the ID of a member, grantee or delegate**, not the name or email address. AWS accepts all three, but returns only the ID, so deploy couldn't find what it created. Your code can only contain an ID such as `12345678-1234-1234-1234-123456789012`, or one that starts with `S-` or `r-`.
- **Deploy refuses something that already exists.** If someone else creates the same thing just before deploy does, deploy overwrites it or takes it over.

## Access control rule

This rule blocks IMAP outside the office network:

```ts [infra/mail.ts]
import { WorkMailAccessControlRule } from "@notation/aws/resources/workmail";

const OrganizationId = "m-0123456789abcdef0123456789abcdef";

export const imap = new WorkMailAccessControlRule("mail:imap", {
  config: {
    OrganizationId,
    Name: "office-imap-only",
    Effect: "DENY",
    Description: "Blocks IMAP outside the office",
    Actions: ["IMAP"],
    NotIpRanges: ["192.0.2.0/24"],
  },
});
```

`Actions`, `IpRanges`, `UserIds` and `ImpersonationRoleIds` say when the rule applies. `NotActions`, `NotIpRanges`, `NotUserIds` and `NotImpersonationRoleIds` say when it doesn't. Deploy removes a condition that you remove from your code, so the rule can then apply to more users. Mail clients can take 5 minutes to follow a change.

**An organization without any rule blocks every mailbox.** A new organization has a rule that allows everyone. Keep it, or another rule with the effect `"ALLOW"`, when you destroy a rule.

## Group membership

```ts [infra/mail.ts]
import { WorkMailGroupMembership } from "@notation/aws/resources/workmail";

export const ana = new WorkMailGroupMembership("mail:support-ana", {
  config: {
    OrganizationId,
    GroupId: "11111111-2222-3333-4444-555555555555",
    MemberId: "66666666-7777-8888-9999-000000000000",
  },
});
```

`MemberId` is a user or another group. Destroying the membership removes the member from the group, and keeps both.

## Mailbox permission

```ts [infra/mail.ts]
import { WorkMailMailboxPermission } from "@notation/aws/resources/workmail";

export const assistant = new WorkMailMailboxPermission("mail:assistant", {
  config: {
    OrganizationId,
    EntityId: "66666666-7777-8888-9999-000000000000",
    GranteeId: "12345678-1234-1234-1234-123456789012",
    PermissionValues: ["SEND_ON_BEHALF"],
  },
});
```

`EntityId` is the owner of the mailbox, and `GranteeId` gets the access. The values are `"FULL_ACCESS"`, `"SEND_AS"` and `"SEND_ON_BEHALF"`. Deploy manages all values of this grantee for the mailbox together. Destroying the permission takes them all away.

## Resource delegate

```ts [infra/mail.ts]
import { WorkMailResourceDelegate } from "@notation/aws/resources/workmail";

export const reception = new WorkMailResourceDelegate("mail:room-reception", {
  config: {
    OrganizationId,
    ResourceId: "r-0123456789a0123456789b0123456789",
    EntityId: "66666666-7777-8888-9999-000000000000",
  },
});
```

The delegate, a user or a group, answers booking requests for the room. Keep at least one delegate if the room doesn't answer requests by itself.

## Permissions

Deploy needs these permissions of `workmail`:

| Resource            | Permissions                                                                                |
| :------------------ | :----------------------------------------------------------------------------------------- |
| Access control rule | `PutAccessControlRule`, `ListAccessControlRules`, `DeleteAccessControlRule`                |
| Group membership    | `AssociateMemberToGroup`, `ListGroupMembers`, `DisassociateMemberFromGroup`                |
| Mailbox permission  | `PutMailboxPermissions`, `ListMailboxPermissions`, `DeleteMailboxPermissions`              |
| Resource delegate   | `AssociateDelegateToResource`, `ListResourceDelegates`, `DisassociateDelegateFromResource` |
