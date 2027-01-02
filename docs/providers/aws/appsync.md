# AWS AppSync

AWS AppSync hosts two kinds of API: GraphQL APIs, and Event APIs that send messages to subscribers over WebSockets. These resources manage what an API does with a request, and the domain name that it's reached at.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`AppSyncDataSource`](#data-source) | A backend that an API reads from or writes to | **Untested** |
| [`AppSyncResolver`](#resolver) | The code that answers a field of a GraphQL schema | **Untested** |
| [`AppSyncApiCache`](#api-cache) | A cache for the responses of a GraphQL API | **Untested** |
| [`AppSyncChannelNamespace`](#channel-namespace) | Who can use a group of channels of an Event API | **Untested** |
| [`AppSyncDomainName`](#domain-name) | A domain name of your own for an API | **Untested** |

AppSync is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-appsync")
```

Notation doesn't manage the APIs themselves, their schemas or pipeline functions. Create them outside Notation and use their IDs in your code.

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/appsync`.

- **Names and `ApiId` are fixed.** Deploy refuses a change of them, and fails if the resource already exists.
- **Some settings are required**, such as `Description` and `MetricsConfig`. AWS doesn't document whether an update that leaves out a setting also clears it.
- **Check AWS after you remove an optional setting.** Deploy leaves it out of the update. If each later deploy plans the same change, AWS has kept the old value.

## Data source

A data source connects an API to a backend. `Type` names the kind of backend, and one other parameter has its settings. This one reads a DynamoDB table:

```ts [infra/graphql.ts]
import { AppSyncDataSource } from "@notation/aws/resources/appsync";

export const orders = new AppSyncDataSource("graphql:orders", {
  config: {
    ApiId: "abcdefghijklmnopqrstuvwxyz",
    DataSourceName: "orders",
    Description: "The orders table",
    Type: "AMAZON_DYNAMODB",
    DynamodbConfig: { tableName: "shop-orders", awsRegion: "eu-west-1" },
    ServiceRoleArn: "arn:aws:iam::123456789012:role/appsync-orders",
    MetricsConfig: "DISABLED",
  },
});
```

`ServiceRoleArn` is a role that AppSync can assume to use the backend. Deploy doesn't check its permissions.

| `Type` | Settings |
| :--- | :--- |
| `AMAZON_DYNAMODB` | `DynamodbConfig` |
| `AWS_LAMBDA` | `LambdaConfig` |
| `HTTP` | `HttpConfig` |
| `AMAZON_EVENTBRIDGE` | `EventBridgeConfig` |
| `RELATIONAL_DATABASE` | `RelationalDatabaseConfig` |
| `AMAZON_OPENSEARCH_SERVICE` | `OpenSearchServiceConfig` |
| `AMAZON_ELASTICSEARCH` | `ElasticsearchConfig`. AWS recommends `AMAZON_OPENSEARCH_SERVICE` for new data sources |
| `AMAZON_BEDROCK_RUNTIME`, `NONE` | No settings |

## Resolver

A resolver is the code that AppSync runs for a field of the schema. This one answers the query `order` from the data source above:

```ts [infra/graphql.ts]
import { AppSyncResolver } from "@notation/aws/resources/appsync";

export const getOrder = new AppSyncResolver("graphql:get-order", {
  config: {
    ApiId: "abcdefghijklmnopqrstuvwxyz",
    TypeName: "Query",
    FieldName: "order",
    DataSourceName: orders.outputRef("DataSourceName"),
    Runtime: { name: "APPSYNC_JS", runtimeVersion: "1.0.0" },
    Code: `
      import { util } from "@aws-appsync/utils";
      export const request = (ctx) => ({
        operation: "GetItem",
        key: util.dynamodb.toMapValues({ id: ctx.args.id }),
      });
      export const response = (ctx) => ctx.result;
    `,
    MetricsConfig: "DISABLED",
  },
});
```

`Code` and `Runtime` go together. Older resolvers use `RequestMappingTemplate` and `ResponseMappingTemplate` instead.

`Kind` is `"UNIT"` by default, which uses a single data source. Set it to `"PIPELINE"` to run up to 10 functions in order, with their IDs in `PipelineConfig.functions`. The other settings are `CachingConfig`, `MaxBatchSize` and `SyncConfig`.

The field has no resolver after a delete.

## API cache

A GraphQL API can have one cache, which runs on an instance that AWS bills for each hour:

```ts [infra/graphql.ts]
import { AppSyncApiCache } from "@notation/aws/resources/appsync";

export const cache = new AppSyncApiCache("graphql:cache", {
  config: {
    ApiId: "abcdefghijklmnopqrstuvwxyz",
    Type: "SMALL",
    ApiCachingBehavior: "PER_RESOLVER_CACHING",
    Ttl: 300,
    HealthMetricsConfig: "DISABLED",
  },
});
```

`Ttl` is from 1 to 3,600 seconds. With `"PER_RESOLVER_CACHING"`, only resolvers that have a `CachingConfig` use the cache. Deploy waits until AWS has created, changed or deleted the cache.

AWS encrypts new caches and has deprecated `TransitEncryptionEnabled` and `AtRestEncryptionEnabled`. They can't change after the create, and deploy doesn't notice if they differ.

## Channel namespace

The channels of an Event API are grouped by the first part of their path. A channel namespace sets who can publish and subscribe to a group, and the code that handles its events:

```ts [infra/events.ts]
import { AppSyncChannelNamespace } from "@notation/aws/resources/appsync";

export const deliveries = new AppSyncChannelNamespace("events:deliveries", {
  config: {
    ApiId: "zyxwvutsrqponmlkjihgfedcba",
    ChannelNamespaceName: "deliveries",
    PublishAuthModes: [{ authType: "AWS_IAM" }],
    SubscribeAuthModes: [{ authType: "AMAZON_COGNITO_USER_POOLS" }],
    Tags: { team: "logistics" },
  },
});
```

It applies to channels such as `/deliveries/42`. Set up each `authType` on the Event API first. Without `PublishAuthModes` or `SubscribeAuthModes`, the defaults of the API apply.

Set `CodeHandlers` to filter or change events with code. Set `HandlerConfigs` to send them to a data source.

## Domain name

A domain name replaces the one that AWS generates for an API:

```ts [infra/graphql.ts]
import { AppSyncDomainName } from "@notation/aws/resources/appsync";

export const domain = new AppSyncDomainName("graphql:domain", {
  config: {
    DomainName: "graphql.example.com",
    CertificateArn:
      "arn:aws:acm:us-east-1:123456789012:certificate/5f0e7c1a-7a0e-4a3c-9c7f-1d2e3f4a5b6c",
    Description: "The shop's API",
  },
});
```

The certificate must be in `us-east-1` and cover the name. Point a DNS record of your domain at the output `AppsyncDomainName`. For an alias record in Route 53, also use the output `HostedZoneId`.

**Notation doesn't connect the domain name to an API.** Do that in the AppSync console or with the AWS CLI.

`CertificateArn` can't change, and deploy doesn't notice if it differs from your code. After a delete, AWS no longer has the domain that your DNS record points to.

## Permissions

Deploy needs these permissions of `appsync`:

| Resource | Permissions |
| :--- | :--- |
| Data source | `CreateDataSource`, `GetDataSource`, `UpdateDataSource` and `DeleteDataSource`, with `iam:PassRole` for `ServiceRoleArn` |
| Resolver | `CreateResolver`, `GetResolver`, `UpdateResolver` and `DeleteResolver` |
| API cache | `CreateApiCache`, `GetApiCache`, `UpdateApiCache` and `DeleteApiCache` |
| Channel namespace | `CreateChannelNamespace`, `GetChannelNamespace`, `UpdateChannelNamespace` and `DeleteChannelNamespace` |
| Domain name | `CreateDomainName`, `GetDomainName`, `UpdateDomainName` and `DeleteDomainName`. AWS also needs permission to update CloudFront distributions and describe the certificate |
| Channel namespace and domain name with `Tags` | `TagResource` and `UntagResource` |
