# Amazon OpenSearch Serverless

Amazon OpenSearch Serverless runs search and vector search without servers to manage. A collection contains indexes, and an index contains your documents.

> **These resources are Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                           | Manages                                            | Status       |
| :-------------------------------------------------------------- | :------------------------------------------------- | :----------- |
| [`OpenSearchServerlessCollection`](#collection)                 | A collection of indexes, with its endpoints        | **Untested** |
| [`OpenSearchServerlessCollectionGroup`](#collection-group)      | Capacity limits that several collections share     | **Untested** |
| [`OpenSearchServerlessIndex`](#index)                           | An index and its schema                            | **Untested** |
| [`OpenSearchServerlessIngestionStream`](#ingestion-stream)      | A stream that copies documents from S3 to an index | **Untested** |
| [`OpenSearchServerlessSecurityConfig`](#security-configuration) | A SAML identity provider for OpenSearch Dashboards | **Untested** |
| [`OpenSearchServerlessVpcEndpoint`](#vpc-endpoint)              | Private access to collections from a VPC           | **Untested** |

OpenSearch Serverless is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-opensearchserverless")
```

Import the classes from the path of the service, `@notation/aws/resources/opensearchserverless`.

**Notation has no resource for the access policies and security policies yet.** A collection needs a network policy and a data access policy before you can use its endpoint, so create them with another tool.

A **fixed** parameter can't change after the resource is created. Deploy refuses the change, and can't see one that was made outside your code.

## Collection

```ts [infra/search.ts]
import { OpenSearchServerlessCollection } from "@notation/aws/resources/opensearchserverless";

export const products = new OpenSearchServerlessCollection("products", {
  config: {
    CollectionName: "shop-products",
    Type: "SEARCH",
    Description: "Products of the shop",
    DeletionProtection: "ENABLED",
    EncryptionConfig: { aWSOwnedKey: true },
  },
});
```

**Destroying a collection permanently deletes its indexes and documents.** AWS refuses to delete a collection while `DeletionProtection` is `"ENABLED"`. To destroy it, set `"DISABLED"` and deploy first.

Deploy waits until the collection is active. It fails if the name is taken. The outputs are `CollectionId`, `Arn`, `CollectionEndpoint` and `DashboardEndpoint`.

| Parameter             | Description                                                                                               |
| :-------------------- | :-------------------------------------------------------------------------------------------------------- |
| `CollectionName`      | Required, fixed                                                                                           |
| `Description`         | Required, because AWS doesn't document how to clear it                                                    |
| `DeletionProtection`  | Required. `"ENABLED"` or `"DISABLED"`                                                                     |
| `Type`                | Fixed. `"SEARCH"`, `"TIMESERIES"` or `"VECTORSEARCH"`                                                     |
| `EncryptionConfig`    | Fixed. `aWSOwnedKey` or the `kmsKeyArn` of your key. Without it, an encryption policy must match the name |
| `StandbyReplicas`     | Fixed. `"ENABLED"` or `"DISABLED"`                                                                        |
| `CollectionGroupName` | Fixed. The name of a [collection group](#collection-group)                                                |
| `VectorOptions`       | `ServerlessVectorAcceleration`, which is `"ENABLED"`, `"DISABLED"` or `"ALLOWED"`                         |
| `Tags`                | An object with a value for each key                                                                       |

To turn off vector acceleration, set it to `"DISABLED"`. AWS might keep the old value if you only remove `VectorOptions`.

## Collection group

The collections of a group share its capacity. The limits are in OpenSearch Compute Units (OCUs):

```ts [infra/search.ts]
import { OpenSearchServerlessCollectionGroup } from "@notation/aws/resources/opensearchserverless";

export const shared = new OpenSearchServerlessCollectionGroup("shared", {
  config: {
    CollectionGroupName: "shop-search",
    Description: "Capacity of the shop's collections",
    StandbyReplicas: "ENABLED",
    CapacityLimits: {
      minIndexingCapacityInOCU: 0,
      maxIndexingCapacityInOCU: 4,
      minSearchCapacityInOCU: 0,
      maxSearchCapacityInOCU: 4,
    },
  },
});
```

`CollectionGroupName` and `StandbyReplicas` are required and fixed. `Description` and `CapacityLimits` are required and can change. **Set all four limits**, because AWS resets a limit that an update leaves out to its default. `Generation` is fixed, and is `"CLASSIC"` or `"NEXTGEN"`. `Tags` can change.

Delete the collections of a group before you delete the group.

## Index

```ts [infra/catalogue.ts]
import { OpenSearchServerlessIndex } from "@notation/aws/resources/opensearchserverless";
import { products } from "./search";

export const catalogue = new OpenSearchServerlessIndex("catalogue", {
  config: {
    CollectionId: products.outputRef("CollectionId"),
    IndexName: "catalogue",
    IndexSchema: {
      mappings: { properties: { title: { type: "text" } } },
    },
  },
});
```

All three parameters are required, and only `IndexSchema` can change. **Destroying an index deletes its documents.** Deploy fails if the index already exists.

AWS doesn't document whether it returns the schema exactly as you wrote it. If it adds settings, plan shows a change on every deploy. Copy the settings into your code to stop it.

## Ingestion stream

An ingestion stream reads S3 event notifications from an SQS queue, and copies the new objects to an index. The collection must be of the `NEXTGEN` generation:

```ts [infra/search.ts]
import { OpenSearchServerlessIngestionStream } from "@notation/aws/resources/opensearchserverless";

export const imports = new OpenSearchServerlessIngestionStream("imports", {
  config: {
    CollectionId: "abcdefghij0123456789",
    IngestionStreamName: "product-imports",
    IndexName: "catalogue",
    RoleArn: "arn:aws:iam::123456789012:role/product-imports",
    Source: {
      s3: {
        sqsArn: "arn:aws:sqs:eu-west-1:123456789012:product-imports",
        buckets: [
          { bucket: "arn:aws:s3:::shop-imports", initialScan: "ENABLED" },
        ],
      },
    },
  },
});
```

Only `Tags` can change. AWS has no call that updates the other parameters. `FailureIndexName` is optional, and defaults to the index name with `-ingestion-failures`.

The scan of existing objects runs once and doesn't retry. Give the role access to the queue, the bucket and the index first. Destroying the stream stops the ingestion and keeps the documents, the bucket and the queue. AWS reserves the name for about 24 hours after that.

## Security configuration

A security configuration lets the users of a SAML identity provider sign in:

```ts [infra/search.ts]
import { OpenSearchServerlessSecurityConfig } from "@notation/aws/resources/opensearchserverless";

declare const metadata: string;

export const staff = new OpenSearchServerlessSecurityConfig("staff", {
  config: {
    Type: "saml",
    SecurityConfigName: "staff",
    Description: "Staff accounts",
    SamlOptions: {
      metadata,
      groupAttribute: "groups",
      sessionTimeout: 60,
    },
  },
});
```

`metadata` is the XML file of your identity provider. All four parameters are required, and `Type` and `SecurityConfigName` are fixed. **Use only the type `"saml"`.** Notation can't manage IAM Identity Center or IAM federation with this class. Leave out `IamFederationOptions`.

After you destroy the configuration, the users and groups of the provider lose their access.

## VPC endpoint

An endpoint lets the clients in a VPC reach your collections without the internet:

```ts [infra/search.ts]
import { OpenSearchServerlessVpcEndpoint } from "@notation/aws/resources/opensearchserverless";

export const access = new OpenSearchServerlessVpcEndpoint("search-access", {
  config: {
    VpcEndpointName: "shop-search",
    VpcId: "vpc-0a1b2c3d4e5f60001",
    SubnetIds: ["subnet-0a1b2c3d4e5f60001", "subnet-0a1b2c3d4e5f60002"],
    SecurityGroupIds: ["sg-0a1b2c3d4e5f60001"],
  },
});
```

All four parameters are fixed. To change the subnets or the security groups, declare another endpoint with a new ID and name, then remove the old one. Deploy doesn't notice if someone changes them in AWS. The output is `VpcEndpointId`. Name it in the network policy of a collection to allow access through the endpoint.

**A destroy can report an error after AWS has deleted the endpoint.** AWS doesn't document the error code for an endpoint that is gone, so deploy doesn't treat it as deleted. Run the command again, and it finishes. If someone deletes the endpoint outside your code, plan and deploy can fail in the same way.

## Permissions

Deploy needs these permissions of `aoss`:

| Class                                 | Permissions                                                                                                                        |
| :------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------- |
| `OpenSearchServerlessCollection`      | `CreateCollection`, `BatchGetCollection`, `UpdateCollection`, `DeleteCollection`, and `AddCollectionToCollectionGroup` for a group |
| `OpenSearchServerlessCollectionGroup` | `CreateCollectionGroup`, `BatchGetCollectionGroup`, `UpdateCollectionGroup`, `DeleteCollectionGroup`                               |
| `OpenSearchServerlessIndex`           | `CreateIndex`, `GetIndex`, `UpdateIndex`, `DeleteIndex`                                                                            |
| `OpenSearchServerlessIngestionStream` | `CreateIngestionStream`, `GetIngestionStream`, `DeleteIngestionStream`, and `iam:PassRole` for the role                            |
| `OpenSearchServerlessSecurityConfig`  | `CreateSecurityConfig`, `GetSecurityConfig`, `UpdateSecurityConfig`, `DeleteSecurityConfig`                                        |
| `OpenSearchServerlessVpcEndpoint`     | `CreateVpcEndpoint`, `BatchGetVpcEndpoint`, `DeleteVpcEndpoint`                                                                    |

The first, second and fourth class also need `ListTagsForResource`, `TagResource` and `UntagResource`.
