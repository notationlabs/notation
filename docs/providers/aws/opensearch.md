# Amazon OpenSearch Service

Amazon OpenSearch Service runs OpenSearch clusters, which it calls domains. Notation manages parts of it: accepting a connection from another domain, the web interface, and loading data from S3. Create the domains outside Notation. [OpenSearch Serverless](./opensearchserverless.md) is a separate service.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class                                                | Manages                                             | Status       |
| :--------------------------------------------------- | :-------------------------------------------------- | :----------- |
| [`OpenSearchInboundConnection`](#inbound-connection) | Your acceptance of a connection from another domain | **Untested** |
| [`OpenSearchApplication`](#application)              | A web interface for your domains                    | **Untested** |
| [`OpenSearchIngestionStream`](#ingestion-stream)     | A stream from S3 into an index                      | **Untested** |

OpenSearch Service is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-opensearch")
```

## Inbound connection

A connection lets one domain search another. The owner of the source domain requests it, and gets an ID. The owner of the destination domain accepts it with that ID:

```ts [infra/search.ts]
import { OpenSearchInboundConnection } from "@notation/aws/resources/opensearch";

export const partner = new OpenSearchInboundConnection("search:partner", {
  config: { ConnectionId: "ocs-0a1b2c3d4e5f6a7b8" },
});
```

**Deploy accepts the request without checking who made it.** Look at the source domain and its account in AWS before you add the ID to your code.

Deploy counts a request that is still pending as a resource that doesn't exist yet. It refuses a connection that was already accepted. If someone else accepts the request just before deploy does, deploy can take the connection over. Then deploy waits until the connection is active.

**A destroy deletes the connection for both domains.** The source must then send a new request, which has a new ID. `ConnectionId` is fixed, so declare the new connection with another ID in your code too.

Deploy needs the permissions `es:AcceptInboundConnection`, `es:DescribeInboundConnections` and `es:DeleteInboundConnection`.

## Application

An application is a web interface in which people search the data of one or more domains:

```ts [infra/search.ts]
import { OpenSearchApplication } from "@notation/aws/resources/opensearch";

export const search = new OpenSearchApplication("search:app", {
  config: {
    ApplicationName: "shop-search",
    DataSources: [
      { dataSourceArn: "arn:aws:es:eu-west-1:123456789012:domain/shop" },
    ],
  },
});
```

`AppConfigs` names the administrators, and `IamIdentityCenterOptions` lets people sign in with IAM Identity Center. Deploy can change both and `DataSources`, but refuses to remove them. `ApplicationName` and `KmsKeyArn` can't change. Deploy fails if the name is in use, and waits until the application is ready. The output `Endpoint` is its address.

**Destroy deletes the workspaces and dashboards in the application.** The domains keep their data.

## Ingestion stream

An ingestion stream reads new JSON files from S3 into an index:

```ts [infra/search.ts]
import { OpenSearchIngestionStream } from "@notation/aws/resources/opensearch";

export const products = new OpenSearchIngestionStream("search:products", {
  config: {
    DomainName: "shop",
    IngestionStreamName: "products",
    IndexName: "products",
    Source: {
      S3: {
        SqsArn: "arn:aws:sqs:eu-west-1:123456789012:products",
        Buckets: [{ Bucket: "shop-products" }],
      },
    },
    RoleArn: "arn:aws:iam::123456789012:role/shop-ingestion",
  },
});
```

The bucket must send its event notifications to the SQS queue. The role needs access to the bucket and the queue, and to the index in the domain. Deploy waits until the stream is active, but doesn't check whether it loads your files.

**Only `TagList` can change.** To change anything else, declare another stream with a new ID and name. The documents stay in the index after a destroy.

If a deploy stops while it creates an application or a stream, look for it in AWS before you deploy again, and delete it if it is yours.

## Permissions of applications and streams

Deploy needs these permissions of `es`, and `ListTags`, `AddTags` and `RemoveTags` for the tags:

| Resource         | Permissions                                                                                             |
| :--------------- | :------------------------------------------------------------------------------------------------------ |
| Application      | `CreateApplication`, `GetApplication`, `UpdateApplication`, `DeleteApplication`                         |
| Ingestion stream | `CreateIngestionStream`, `GetIngestionStream`, `DeleteIngestionStream`, and `iam:PassRole` for the role |
