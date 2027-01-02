# Amazon WorkMail

Amazon WorkMail hosts email and calendars for an organization. These resources manage users, groups and rooms, and say who can use a mailbox from where.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                              | Manages                                             | Status       |
| :----------------------------------------------------------------- | :-------------------------------------------------- | :----------- |
| [`WorkMailUser`](#user)                                            | A person with a mailbox                             | **Untested** |
| [`WorkMailGroup`](#group)                                          | A group that can receive email                      | **Untested** |
| [`WorkMailResource`](#room-or-equipment)                           | A room or equipment that people can book            | **Untested** |
| [`WorkMailAlias`](#alias)                                          | Another email address of a user, group or room      | **Untested** |
| [`WorkMailImpersonationRole`](#impersonation-role)                 | An app's access to the mailboxes of users           | **Untested** |
| [`WorkMailMobileDeviceAccessRule`](#mobile-device-access-rule)     | The phones that can sync email                      | **Untested** |
| [`WorkMailAvailabilityConfiguration`](#availability-configuration) | Free and busy times from another calendar system    | **Untested** |
| [`WorkMailAccessControlRule`](#access-control-rule)                | From where, and how, users can open their mailboxes | **Untested** |
| [`WorkMailGroupMembership`](#group-membership)                     | A user or group in a group                          | **Untested** |
| [`WorkMailMailboxPermission`](#mailbox-permission)                 | Access to the mailbox of someone else               | **Untested** |
| [`WorkMailResourceDelegate`](#resource-delegate)                   | Who answers the bookings of a room or equipment     | **Untested** |

WorkMail is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-workmail")
```

Import the classes from the path of the service, `@notation/aws/resources/workmail`.

Notation has no resource for organizations. Create one outside Notation and pass its ID.

## What the resources have in common

- **Some parameters are fixed.** You can't change a parameter that identifies the resource, such as `OrganizationId`, or the name of a user or group. Aliases, group memberships and resource delegates are fixed as a whole. To change a fixed parameter, declare another resource with a new ID, then remove the old one.
- **Use the ID of a member, grantee or delegate**, such as `ana.outputRef("UserId")`, not the name or email address. AWS accepts all three, but returns only the ID, so deploy couldn't find what it created. Your code can only contain an ID such as `12345678-1234-1234-1234-123456789012`, or one that starts with `S-` or `r-`.
- **Some parameters can't be removed.** Deploy refuses to remove an optional parameter of a user, group, room, impersonation role or mobile device access rule once it is set. Change it instead.
- **Deploy refuses something that already exists.** For a rule, membership, permission, delegate or alias, if someone else creates the same thing just before deploy does, deploy overwrites it or takes it over.

## User

```ts [infra/mail.ts]
import { WorkMailUser } from "@notation/aws/resources/workmail";

export const ana = new WorkMailUser("mail:ana", {
  config: {
    OrganizationId: "m-0123456789abcdef0123456789abcdef",
    Name: "ana",
    DisplayName: "Ana Silva",
    Password: process.env.ANA_PASSWORD!,
  },
});
```

**Deploy doesn't enable the user.** Enable the user in the WorkMail console, which creates the mailbox and sets the email address.

Notation marks `Password` as sensitive. Never write it in your code. When you change it, deploy resets the password of the user. Deploy can't see whether the user has changed it.

The resource doesn't manage contact details, such as the phone number and job title. **An update of the user might clear contact details that you set elsewhere**, because AWS expects the full data of a user in each update. It might also clear an optional parameter that isn't in your code, such as `HiddenFromGlobalAddressList`.

**Destroying a user deletes the mailbox for good.** WorkMail keeps an archive for 30 days. AWS deletes only a disabled user, so disable the user in the console first.

## Group

```ts [infra/mail.ts]
import { WorkMailGroup } from "@notation/aws/resources/workmail";

export const support = new WorkMailGroup("mail:support", {
  config: {
    OrganizationId: "m-0123456789abcdef0123456789abcdef",
    Name: "support",
  },
});
```

Enable the group in the console to give it an email address. Only `HiddenFromGlobalAddressList` can change. Destroying a group loses its members and permissions, and keeps the users. AWS deletes only a disabled group.

## Room or equipment

```ts [infra/mail.ts]
import { WorkMailResource } from "@notation/aws/resources/workmail";

export const room = new WorkMailResource("mail:room", {
  config: {
    OrganizationId: "m-0123456789abcdef0123456789abcdef",
    Name: "room-1",
    Type: "ROOM",
    Description: "6 seats, first floor",
  },
});
```

`Type` is `"ROOM"` or `"EQUIPMENT"`. Everything except the organization can change. Enable the room in the console before people book it.

The resource doesn't manage the booking options, such as automatic answers. **Check them after deploy updates a room**, because the update might reset them.

Destroying a room loses its calendar. AWS deletes only a disabled room.

## Alias

```ts [infra/mail.ts]
import { WorkMailAlias } from "@notation/aws/resources/workmail";

export const help = new WorkMailAlias("mail:help", {
  config: {
    OrganizationId: "m-0123456789abcdef0123456789abcdef",
    EntityId: ana.outputRef("UserId"),
    Alias: "help@example.com",
  },
});
```

The domain must be verified in WorkMail, and nobody else can have the address. Write the address in lower case. Destroying an alias stops email to this address.

## Impersonation role

An impersonation role lets an app open mailboxes through Exchange Web Services. This one can read a single mailbox:

```ts [infra/mail.ts]
import { WorkMailImpersonationRole } from "@notation/aws/resources/workmail";

export const archive = new WorkMailImpersonationRole("mail:archive", {
  config: {
    OrganizationId: "m-0123456789abcdef0123456789abcdef",
    Name: "archive",
    Type: "READ_ONLY",
    Rules: [
      {
        ImpersonationRuleId: "ana",
        Effect: "ALLOW",
        TargetUsers: [ana.outputRef("UserId")],
      },
    ],
  },
});
```

A rule with `"DENY"` wins over one with `"ALLOW"`, and a user without a matching rule can't be impersonated. **A rule without `TargetUsers` or `NotTargetUsers` covers every user.** Mailboxes can take 5 minutes to follow a change.

**An update can undo a limit that someone set in the console.** Each update sends `Type` and all the `Rules` in your code, so a user that someone took out can be impersonated again. If you also changed the code of the resource, plan doesn't show this. See [Changes that an update can undo](../../core/reconciliation.md#changes-that-an-update-can-undo).

## Mobile device access rule

```ts [infra/mail.ts]
import { WorkMailMobileDeviceAccessRule } from "@notation/aws/resources/workmail";

export const noAndroid = new WorkMailMobileDeviceAccessRule("mail:android", {
  config: {
    OrganizationId: "m-0123456789abcdef0123456789abcdef",
    Name: "no-android",
    Effect: "DENY",
    DeviceOperatingSystems: ["Android"],
  },
});
```

The rule applies to phones that sync with ActiveSync. The conditions are `DeviceTypes`, `DeviceModels`, `DeviceOperatingSystems` and `DeviceUserAgents`, and each has a version that starts with `Not`. All conditions of a rule must match, and a value matches the start of the text.

**An organization without any rule blocks every phone.** A new organization has a rule that allows all. Keep it, or another rule with the effect `"ALLOW"`. Phones can take 5 minutes to follow a change.

**An update can undo a limit that someone set in the console.** Each update sends all the conditions in your code, so a device that someone took out of the rule can come back. If you also changed the code of the resource, plan doesn't show this. See [Changes that an update can undo](../../core/reconciliation.md#changes-that-an-update-can-undo).

## Availability configuration

A Lambda function can tell WorkMail when people on another domain are free:

```ts [infra/mail.ts]
import { WorkMailAvailabilityConfiguration } from "@notation/aws/resources/workmail";

export const partner = new WorkMailAvailabilityConfiguration("mail:partner", {
  config: {
    OrganizationId: "m-0123456789abcdef0123456789abcdef",
    DomainName: "partner.example.com",
    LambdaProvider: {
      LambdaArn: "arn:aws:lambda:eu-west-1:123456789012:function:availability",
    },
  },
});
```

The policy of the function must let WorkMail invoke it for your organization. Only `LambdaProvider` can change.

**The resource refuses `EwsProvider`**, which asks an Exchange server, because it needs a password that deploy can't hide inside an object. If someone switches the domain to Exchange elsewhere, deploy can't see it. The next change of `LambdaProvider` then replaces the Exchange settings, including the password.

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

**An update can undo a limit that someone set in the console.** Each update sends all the conditions in your code, so an IP range or a user that someone took out of the rule can come back. If you also changed the code of the resource, plan doesn't show this. If someone added a condition that your code doesn't have, an update keeps it. But if a deploy that adds the same condition fails, and you then remove it from your code, the next deploy also removes the condition that someone else added. See [Changes that an update can undo](../../core/reconciliation.md#changes-that-an-update-can-undo).

**An organization without any rule blocks every mailbox.** A new organization has a rule that allows everyone. Keep it, or another rule with the effect `"ALLOW"`, when you destroy a rule.

## Group membership

```ts [infra/mail.ts]
import { WorkMailGroupMembership } from "@notation/aws/resources/workmail";

export const anaInSupport = new WorkMailGroupMembership("mail:support-ana", {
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

| Resource                   | Permissions                                                                                                                               |
| :------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------- |
| User                       | `CreateUser`, `DescribeUser`, `UpdateUser`, `ResetPassword`, `DeleteUser`                                                                 |
| Group                      | `CreateGroup`, `DescribeGroup`, `UpdateGroup`, `DeleteGroup`                                                                              |
| Room or equipment          | `CreateResource`, `DescribeResource`, `UpdateResource`, `DeleteResource`                                                                  |
| Alias                      | `CreateAlias`, `ListAliases`, `DeleteAlias`                                                                                               |
| Impersonation role         | `CreateImpersonationRole`, `GetImpersonationRole`, `UpdateImpersonationRole`, `DeleteImpersonationRole`                                   |
| Mobile device access rule  | `CreateMobileDeviceAccessRule`, `ListMobileDeviceAccessRules`, `UpdateMobileDeviceAccessRule`, `DeleteMobileDeviceAccessRule`             |
| Availability configuration | `CreateAvailabilityConfiguration`, `ListAvailabilityConfigurations`, `UpdateAvailabilityConfiguration`, `DeleteAvailabilityConfiguration` |
| Access control rule        | `PutAccessControlRule`, `ListAccessControlRules`, `DeleteAccessControlRule`                                                               |
| Group membership           | `AssociateMemberToGroup`, `ListGroupMembers`, `DisassociateMemberFromGroup`                                                               |
| Mailbox permission         | `PutMailboxPermissions`, `ListMailboxPermissions`, `DeleteMailboxPermissions`                                                             |
| Resource delegate          | `AssociateDelegateToResource`, `ListResourceDelegates`, `DisassociateDelegateFromResource`                                                |

If the organization uses AWS Managed Microsoft AD with Directory Service Data, users and groups also need the matching permissions of `ds-data`.
