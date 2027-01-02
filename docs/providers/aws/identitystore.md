# AWS Identity Store

The identity store holds the users and groups of IAM Identity Center, with which people sign in to your AWS accounts. Notation can create groups in it.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production users first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                          | Manages          | Status       |
| :----------------------------- | :--------------- | :----------- |
| [`IdentityStoreGroup`](#group) | A group of users | **Untested** |

The identity store is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-identitystore")
```

## Group

Import the class from the path of the service, `@notation/aws/resources/identitystore`:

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

Notation doesn't manage the users, or which of them are in the group. The output `GroupId` is the ID that an assignment needs.

## Permissions

Deploy needs the permissions `CreateGroup`, `DescribeGroup` and `DeleteGroup` of `identitystore`. Some requests also need the permissions with the same names of `sso-directory`.
