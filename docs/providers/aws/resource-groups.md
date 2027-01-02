# AWS Resource Groups

An application in AWS is a group of resources that you see and manage together. A tag-sync task keeps such a group up to date: it adds every resource that has a certain tag.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                         | Manages                                         | Status       |
| :-------------------------------------------- | :---------------------------------------------- | :----------- |
| [`ResourceGroupsTagSyncTask`](#tag-sync-task) | The tag that puts resources into an application | **Untested** |

Resource Groups is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-resource-groups")
```

Import the class from the path of the service, `@notation/aws/resources/resource-groups`.

## Tag-sync task

Notation doesn't manage the group, so create the application first. This task then adds every resource with the tag `app: shop` to it:

```ts [infra/shop.ts]
import { ResourceGroupsTagSyncTask } from "@notation/aws/resources/resource-groups";

export const shopTags = new ResourceGroupsTagSyncTask("shop-tags", {
  config: {
    GroupArn:
      "arn:aws:resource-groups:eu-west-1:123456789012:group/shop/0a1b2c3d4e5f",
    TagKey: "app",
    TagValue: "shop",
    RoleArn: "arn:aws:iam::123456789012:role/shop-tag-sync",
  },
});
```

AWS uses the role to find the resources and to tag them. `GroupArn` must be the ARN of the group, and not its name.

**Nothing of a task can change.** For another tag, declare a task with another ID and remove the old one. Leave `ResourceQuery` out, because AWS takes either a query or a tag, and this resource needs the tag.

After a destroy, AWS no longer adds or removes resources. The group and the resources stay.

## Permissions

Deploy needs `StartTagSyncTask`, `GetTagSyncTask`, `CancelTagSyncTask`, `CreateGroup` and `DeleteGroup` of `resource-groups`, and `iam:PassRole` for the role.
