# AWS Identity Store

The identity store holds the users and groups of IAM Identity Center, with which people sign in to your AWS accounts. Notation can create users and groups in it, and add the users to the groups.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class                                               | Manages                   | Status       |
| :-------------------------------------------------- | :------------------------ | :----------- |
| [`IdentityStoreUser`](#user)                        | A person who signs in     | **Untested** |
| [`IdentityStoreGroup`](#group)                      | A group of users          | **Untested** |
| [`IdentityStoreGroupMembership`](#group-membership) | A user's place in a group | **Untested** |

The identity store is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-identitystore")
```

Import the classes from the path of the service, `@notation/aws/resources/identitystore`.

`IdentityStoreId` is on the settings page of IAM Identity Center. Deploy to its primary Region. If your users and groups come from Active Directory or another identity provider, create them there instead.

## User

```ts [infra/people.ts]
import { IdentityStoreUser } from "@notation/aws/resources/identitystore";

export const ada = new IdentityStoreUser("people:ada", {
  config: {
    IdentityStoreId: "d-1234567890",
    UserName: "ada",
    DisplayName: "Ada Lovelace",
    Name: { GivenName: "Ada", FamilyName: "Lovelace" },
    Emails: [{ Value: "ada@example.com", Type: "work", Primary: true }],
  },
});
```

The new user has no password. IAM Identity Center can send them an email when they first try to sign in, or an administrator can give them a one-time password. The output `UserId` is the ID that a membership or an assignment needs.

**Destroy deletes the user with their sign-in and their access.** To only stop new sign-ins, set `UserStatus` to `"DISABLED"`. Remove the user's assignments to accounts and applications first, or they stay in IAM Identity Center without a user.

### Personal data

Plans, logs and errors hide the names, the addresses and everything else about the person. The [state](../../core/state.md#secret-values) has only a salted hash of each value. **Someone who reads the state can guess a name or an address** and check the guess against its hash, so set only what you need, and limit who can read the state. Deploy never reads other details of the user into the state. An ID such as `people:ada` isn't hidden, so don't put an email address in it.

### Changes

| What you change                                               | What deploy does                                                               |
| :------------------------------------------------------------ | :----------------------------------------------------------------------------- |
| A text, a member of `Name`, or `UserStatus`                   | Updates the user                                                               |
| `Emails`, `PhoneNumbers`, `Addresses`, `Roles` or `Photos`    | Stops with an error. Change them in IAM Identity Center, and then in your code |
| One of these lists, which you remove from your code           | Leaves the user's as they are, and no longer checks them                       |
| A text or a member of `Name`, which you remove from your code | Refuses, because AWS doesn't say how to remove one                             |
| `IdentityStoreId`                                             | Refuses                                                                        |

AWS can update these lists, but it doesn't say in which form. If someone else changes one, deploy reports it and changes nothing.

Each of `Emails`, `PhoneNumbers`, `Addresses` and `Roles` takes one entry, and `Photos` takes up to three. Notation doesn't manage the `Extensions` of a user, such as their cost center.

Deploy fails if another user has the `UserName` or the email address. If a deploy stops during the create, look for the user in IAM Identity Center before you deploy again, and delete them if they are yours.

## Group

```ts [infra/people.ts]
import { IdentityStoreGroup } from "@notation/aws/resources/identitystore";

export const engineers = new IdentityStoreGroup("engineers", {
  config: {
    IdentityStoreId: "d-1234567890",
    DisplayName: "Engineers",
    Description: "People who build the shop",
  },
});
```

**Destroying a group removes its memberships, and its members lose the access to accounts and applications that they had through it.** Remove the group's assignments first, or they stay in IAM Identity Center without a group.

**Deploy can't change a group.** It refuses a change of `DisplayName` and `Description`, and can't see one that someone makes in IAM Identity Center. AWS marks both as sensitive, so Notation treats them as secrets. Deploy fails if another group has the name.

The output `GroupId` is the ID that an assignment needs.

## Group membership

```ts [infra/people.ts]
import { IdentityStoreGroupMembership } from "@notation/aws/resources/identitystore";

export const adaInEngineers = new IdentityStoreGroupMembership(
  "engineers:ada",
  {
    config: {
      IdentityStoreId: "d-1234567890",
      GroupId: engineers.outputRef("GroupId"),
      MemberId: { UserId: ada.outputRef("UserId") },
    },
  },
);
```

The member must be a user, because a group can't contain another group. Nothing can change after the create. Deploy fails if the user is already in the group.

**Destroying a membership takes away the access that the user has through the group.** If a deploy stops during the create, look for the membership in IAM Identity Center before you deploy again, and remove it if it is yours.

## Permissions

| Resource         | Permissions of `identitystore`                                              | Permissions of `sso-directory` for some requests                                        |
| :--------------- | :-------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------- |
| User             | `CreateUser`, `DescribeUser`, `UpdateUser`, `DeleteUser`                    | The same names, and `DescribeUsers`, `UpdateUserName`, `EnableUser`, `DisableUser`      |
| Group            | `CreateGroup`, `DescribeGroup`, `DeleteGroup`                               | The same names                                                                          |
| Group membership | `CreateGroupMembership`, `DescribeGroupMembership`, `DeleteGroupMembership` | `AddMemberToGroup`, `ListGroupsForMember`, `ListGroupsForUser`, `RemoveMemberFromGroup` |
