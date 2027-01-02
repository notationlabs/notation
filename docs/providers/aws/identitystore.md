# AWS Identity Store

The identity store holds the users and groups of IAM Identity Center, with which people sign in to your AWS accounts. Notation can create groups in it, and add users to them.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class                                               | Manages                   | Status       |
| :-------------------------------------------------- | :------------------------ | :----------- |
| [`IdentityStoreGroup`](#group)                      | A group of users          | **Untested** |
| [`IdentityStoreGroupMembership`](#group-membership) | A user's place in a group | **Untested** |

The identity store is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-identitystore")
```

## Group

Import the classes from the path of the service, `@notation/aws/resources/identitystore`:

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

`IdentityStoreId` is on the settings page of IAM Identity Center. Deploy to its primary Region. If your groups come from Active Directory or another identity provider, create them there instead.

**Destroying a group removes its memberships, and its members lose the access to accounts and applications that they had through it.** Remove the group's assignments first, or they stay in IAM Identity Center without a group.

**Deploy can't change a group.** It refuses a change of `DisplayName` and `Description`, and can't see one that someone makes in IAM Identity Center. AWS marks both as sensitive, so Notation treats them as secrets. Deploy fails if another group has the name.

Notation doesn't manage the users, because deploy can't protect their names and email addresses in the state. Create the users in IAM Identity Center. The output `GroupId` is the ID that an assignment needs.

## Group membership

```ts [infra/people.ts]
import { IdentityStoreGroupMembership } from "@notation/aws/resources/identitystore";

export const ada = new IdentityStoreGroupMembership("engineers:ada", {
  config: {
    IdentityStoreId: "d-1234567890",
    GroupId: engineers.outputRef("GroupId"),
    MemberId: { UserId: "11111111-2222-3333-4444-555555555555" },
  },
});
```

The member must be a user, because a group can't contain another group. Nothing can change after the create. Deploy fails if the user is already in the group.

**Destroying a membership takes away the access that the user has through the group.** If a deploy stops during the create, look for the membership in IAM Identity Center before you deploy again, and remove it if it is yours.

## Permissions

| Resource         | Permissions of `identitystore`                                              | Permissions of `sso-directory` for some requests                                        |
| :--------------- | :-------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------- |
| Group            | `CreateGroup`, `DescribeGroup`, `DeleteGroup`                               | The same names                                                                          |
| Group membership | `CreateGroupMembership`, `DescribeGroupMembership`, `DeleteGroupMembership` | `AddMemberToGroup`, `ListGroupsForMember`, `ListGroupsForUser`, `RemoveMemberFromGroup` |
