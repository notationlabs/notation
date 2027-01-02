# AWS Entity Resolution

AWS Entity Resolution finds records that describe the same person or product in different datasets. These resources describe the columns of your data, and how to map the IDs of one dataset to another.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`EntityResolutionSchemaMapping`](#schema-mapping) | What each column of a table means | **Untested** |
| [`EntityResolutionIdNamespace`](#id-namespace) | A dataset that ID mapping can use | **Untested** |
| [`EntityResolutionIdMappingWorkflow`](#id-mapping-workflow) | How to map the IDs of one dataset to another | **Untested** |

Entity Resolution is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-entityresolution")
```

Import the classes from `@notation/aws/resources/entityresolution`. Names are fixed, and deploy fails if the name already exists. `Description` is always required, because AWS doesn't document whether an update that leaves it out also clears it. For the same reason, deploy refuses to remove an optional setting after you set it.

## Schema mapping

This describes a table of customers, with the columns to match on:

```ts [infra/customers.ts]
import { EntityResolutionSchemaMapping } from "@notation/aws/resources/entityresolution";

export const customers = new EntityResolutionSchemaMapping("customers:schema", {
  config: {
    SchemaName: "shop-customers",
    Description: "Customers of the shop",
    MappedInputFields: [
      { fieldName: "customer_id", type: "UNIQUE_ID" },
      { fieldName: "email", type: "EMAIL_ADDRESS", matchKey: "email" },
    ],
  },
});
```

One column must be the `UNIQUE_ID`. A column without a `matchKey` isn't used to match, but is still in the output. **AWS refuses to change or delete a schema mapping that a workflow uses.** To change the columns then, declare another mapping and point the workflow at it.

## ID namespace

An ID namespace makes a dataset available as the source or the target of an ID mapping. This one is a source:

```ts [infra/customers.ts]
import { EntityResolutionIdNamespace } from "@notation/aws/resources/entityresolution";

export const shopIds = new EntityResolutionIdNamespace("customers:namespace", {
  config: {
    IdNamespaceName: "shop-customers",
    Description: "Customer IDs of the shop",
    Type: "SOURCE",
    InputSourceConfig: [
      {
        inputSourceARN: "arn:aws:glue:eu-west-1:123456789012:table/shop/customers",
        schemaName: customers.outputRef("SchemaName"),
      },
    ],
    RoleArn: "arn:aws:iam::123456789012:role/entity-resolution",
  },
});
```

`Type` can't change. AWS refuses to change or delete a namespace that an ID mapping workflow uses.

## ID mapping workflow

This maps the customers of the shop to those of a target namespace by email address:

```ts [infra/customers.ts]
import { EntityResolutionIdMappingWorkflow } from "@notation/aws/resources/entityresolution";

export const shopToLoyalty = new EntityResolutionIdMappingWorkflow("customers:mapping", {
  config: {
    WorkflowName: "shop-to-loyalty",
    Description: "Shop customers in the loyalty programme",
    InputSourceConfig: [
      {
        inputSourceARN: shopIds.outputRef("IdNamespaceArn").map((arn) => arn!),
        type: "SOURCE",
      },
      {
        inputSourceARN:
          "arn:aws:entityresolution:eu-west-1:123456789012:idnamespace/loyalty",
        type: "TARGET",
      },
    ],
    IdMappingTechniques: {
      idMappingType: "RULE_BASED",
      ruleBasedProperties: {
        ruleDefinitionType: "SOURCE",
        attributeMatchingModel: "ONE_TO_ONE",
        recordMatchingModel: "ONE_SOURCE_TO_ONE_TARGET",
        rules: [{ ruleName: "email", matchingKeys: ["email"] }],
      },
    },
    OutputSourceConfig: [{ outputS3Path: "s3://shop-mappings/loyalty/" }],
    RoleArn: "arn:aws:iam::123456789012:role/entity-resolution",
  },
});
```

Deploy only defines the workflow, and never runs it. Destroy leaves the output in S3.

## Limitations

- A workflow or namespace can't set `providerConfiguration` of a provider service, because AWS doesn't describe its shape. An update can remove a value that was set outside Notation.
- Only schema mappings have `Tags`. AWS doesn't say clearly whether the tags of the other two can change.

## Permissions

Deploy needs the permissions of `entityresolution` to create, get, update and delete each resource, such as `CreateSchemaMapping`, `GetSchemaMapping`, `UpdateSchemaMapping` and `DeleteSchemaMapping`. Schema mappings also need `ListTagsForResource`, `TagResource` and `UntagResource`. A resource with `RoleArn` needs `iam:PassRole` for the role.
