# AWS Service Catalog AppRegistry

AppRegistry lists the applications of an account and the AWS resources that belong to each. An attribute group holds facts about applications, such as their owner. AWS has closed AppRegistry to new customers.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class                                                         | Manages                           | Status       |
| :------------------------------------------------------------ | :-------------------------------- | :----------- |
| [`ServiceCatalogAppRegistryApplication`](#application)        | An application                    | **Untested** |
| [`ServiceCatalogAppRegistryAttributeGroup`](#attribute-group) | Facts about applications, as JSON | **Untested** |

AppRegistry is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-service-catalog-appregistry")
```

Import the classes from the path of the service, `@notation/aws/resources/service-catalog-appregistry`.

## Application

```ts [infra/registry.ts]
import { ServiceCatalogAppRegistryApplication } from "@notation/aws/resources/service-catalog-appregistry";

export const shop = new ServiceCatalogAppRegistryApplication("registry:shop", {
  config: { ApplicationName: "shop", Description: "The web shop" },
});
```

Deploy fails if the name is in use, and waits until AWS has made a resource group for the application. The output `ApplicationTag` is the tag that marks a resource as a part of the application. The other outputs are `ApplicationId` and `Arn`.

`ApplicationName` can't change, and deploy refuses to remove `Description`. Remove the application's resources and attribute groups before you destroy it.

## Attribute group

```ts [infra/registry.ts]
import { ServiceCatalogAppRegistryAttributeGroup } from "@notation/aws/resources/service-catalog-appregistry";

export const facts = new ServiceCatalogAppRegistryAttributeGroup(
  "registry:facts",
  {
    config: {
      AttributeGroupName: "shop-facts",
      Attributes: JSON.stringify({ owner: "checkout-team", tier: 1 }),
    },
  },
);
```

`Attributes` is a string of JSON with up to 8,000 characters. **Don't put secrets in it**, because the state stores it as plain text. `AttributeGroupName` can't change, and deploy refuses to remove `Description`.

Notation doesn't link attribute groups or resources to an application. Do that in AppRegistry.

## After an interrupted create

AWS assigns the ID. If a deploy stops during the create, look for the resource in AWS before you deploy again, and delete it if it is yours.

## Permissions

Deploy needs these permissions of `servicecatalog`, and `TagResource` and `UntagResource` for the tags:

| Resource        | Permissions                                                                                 |
| :-------------- | :------------------------------------------------------------------------------------------ |
| Application     | `CreateApplication`, `GetApplication`, `UpdateApplication`, `DeleteApplication`             |
| Attribute group | `CreateAttributeGroup`, `GetAttributeGroup`, `UpdateAttributeGroup`, `DeleteAttributeGroup` |
