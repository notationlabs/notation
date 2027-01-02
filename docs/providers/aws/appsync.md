# AWS AppSync

AWS AppSync hosts two kinds of API: GraphQL APIs, and Event APIs that send messages to subscribers over WebSockets. These resources manage the APIs, what they do with a request, and the domain names that they're reached at.

| Class | Manages |
| :--- | :--- |
| [`AppSyncGraphqlApi`](#graphql-api) | A GraphQL API, without its schema |
| [`AppSyncGraphqlSchema`](#graphql-schema) | The schema of a GraphQL API |
| [`AppSyncSourceApiAssociation`](#source-api-association) (**Untested**) | A source API of a merged API |
| [`AppSyncApi`](#event-api) | An Event API |
| [`AppSyncAccessKey`](#access-key) | A key that clients send to an API |
| [`AppSyncDataSource`](#data-source) | A backend that an API reads from or writes to |
| [`AppSyncResolver`](#resolver) | The code that answers a field of a GraphQL schema |
| [`AppSyncFunction`](#function) | A step that several resolvers can share |
| [`AppSyncApiCache`](#api-cache) (**Untested**) | A cache for the responses of a GraphQL API |
| [`AppSyncChannelNamespace`](#channel-namespace) | Who can use a group of channels of an Event API |
| [`AppSyncDomainName`](#domain-name) (**Untested**) | A domain name of your own for an API |
| [`AppSyncDomainNameApiAssociation`](#connect-a-domain-name) (**Untested**) | The API that answers at a domain name |

> **Untested resources only follow AWS's documentation.** Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

AppSync is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-appsync")
```

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/appsync`.

- **`ApiId` is fixed**, and so are the names of data sources, resolvers, channel namespaces and domains. Deploy fails if the resource already exists.
- **Names of APIs and functions aren't unique.** If a create is interrupted, look in AppSync for an API or function that it left behind before you deploy again.
- **You can remove an optional setting.** For the tested resources, deploy then sets it back to the default of AppSync. The only exception is `MergedApiExecutionRoleArn`, which a merged API always needs.
- **Deploy only compares the members of an object that your code sets** in `LogConfig`, `OpenIDConnectConfig`, `LambdaAuthorizerConfig`, `AdditionalAuthenticationProviders`, `EventConfig` and `DynamodbConfig`. AppSync fills in others, such as the lifetime of a token. Deploy doesn't notice if someone changes a member that your code leaves out.

## Replacement

Plan and deploy refuse to replace these resources, because that would cut off clients:

| Class | What a replacement would do |
| :--- | :--- |
| `AppSyncGraphqlApi`, `AppSyncApi` | Delete everything in the API, and give it another address |
| `AppSyncDataSource` | Stop the resolvers, functions and channel namespaces that use it. AppSync also refuses to delete it while they do |
| `AppSyncFunction` | Stop the resolvers that use it. AppSync also refuses to delete it while they do |
| `AppSyncResolver` | Leave its field without an answer |
| `AppSyncChannelNamespace` | Cut off the clients of its channels |
| `AppSyncAccessKey` | Lock out every client that uses the key |

To change a fixed setting, declare a second resource with its own ID. Move the clients, or what else uses the first one, to it. Then remove the first one.

An `AppSyncGraphqlSchema` can move to another `ApiId`. The old API keeps its schema, so its clients notice no change.

**If someone deletes an API outside Notation, the next deploy creates a new API and its schema, and then fails.** What was in the old API is gone, but deploy sees only the new `ApiId` and refuses to replace the rest. Nothing is left to lose then, so [override the protection](../../core/reconciliation.md#loss-protection) for each resource that the error names. Deploy creates them in the new API, which has another address and other keys.

## What the live tests cover

The tests create each tested resource on AWS, deploy it again without a change, update it, repair a change from outside, and destroy it. The exception is the schema, because deploy can't see a change to it. They also check that a replacement is refused, that deploy never takes over a data source, resolver or channel namespace that exists, and that an API with everything in it can be made again after someone deletes it.

They don't cover:

- Requests. The tests send no query and publish no event, so they don't show that a resolver or a handler gives the right answer.
- Merged and private APIs, and Lambda authorizers.
- Data sources other than `HTTP`, `AMAZON_DYNAMODB` and `NONE`.
- `CachingConfig`, `SyncConfig` and `MaxBatchSize` of resolvers and functions. A cache costs money for each hour.

## GraphQL API

A GraphQL API answers queries from one endpoint. This one lets in the users of a Cognito user pool:

```ts [infra/graphql.ts]
import { AppSyncGraphqlApi } from "@notation/aws/resources/appsync";

export const api = new AppSyncGraphqlApi("graphql", {
  config: {
    GraphqlApiName: "shop",
    AuthenticationType: "AMAZON_COGNITO_USER_POOLS",
    UserPoolConfig: {
      userPoolId: "eu-west-1_AbCdEfGhI",
      awsRegion: "eu-west-1",
      defaultAction: "ALLOW",
    },
    IntrospectionConfig: "DISABLED",
    QueryDepthLimit: 10,
  },
});
```

The output `Uris` has the address of the API under `GRAPHQL`. The other outputs are `Arn` and `Dns`. Pass `api.outputRef("ApiId")` to the data sources, resolvers and functions of the API.

A resolver belongs to a field of the schema. Declare the [schema](#graphql-schema) too, and deploy it before the resolvers.

| Parameter | Description |
| :--- | :--- |
| `GraphqlApiName` | Required |
| `AuthenticationType` | Required. `"API_KEY"`, `"AWS_IAM"`, `"AMAZON_COGNITO_USER_POOLS"`, `"OPENID_CONNECT"` or `"AWS_LAMBDA"`. The last three take their settings in `UserPoolConfig`, `OpenIDConnectConfig` and `LambdaAuthorizerConfig` |
| `AdditionalAuthenticationProviders` | More ways to sign in |
| `ApiType` | `"GRAPHQL"` or `"MERGED"`, which joins other APIs. Can't change |
| `MergedApiExecutionRoleArn` | The role that a merged API uses |
| `Visibility` | `"GLOBAL"` or `"PRIVATE"`, for use from a VPC only. Can't change |
| `LogConfig`, `EnhancedMetricsConfig`, `XrayEnabled` | Logs, metrics and traces |
| `IntrospectionConfig` | Whether clients can read the schema. Defaults to `"ENABLED"` |
| `QueryDepthLimit`, `ResolverCountLimit` | Limits for a query. Default to `0`, which is the limit of AWS |
| `OwnerContact` | Who to ask about the API |
| `Tags` | An object with a value for each key |

**Notation doesn't manage the environment variables of an API**, because they can hold secrets that the state would store as plain text.

**Destroying the API deletes everything in it**, such as its schema, data sources and resolvers.

## GraphQL schema

The schema says what clients can ask a GraphQL API:

```ts [infra/graphql.ts]
import { AppSyncGraphqlSchema } from "@notation/aws/resources/appsync";

export const schema = new AppSyncGraphqlSchema("graphql:schema", {
  config: {
    ApiId: api.outputRef("ApiId"),
    Definition: `
      type Order { id: ID! total: Float }
      type Query { order(id: ID!): Order }
    `,
  },
});
```

**Pass `schema.outputRef("ApiId")` to the resolvers**, in place of the ID from the API. Deploy then waits for the schema before it creates them.

`ApiId` is fixed. `Definition` is the whole schema, up to 1 MB. Each change replaces the schema of the API. Deploy waits until AppSync has checked the new schema. If the schema has an error, deploy fails with the message of AppSync, and the API keeps its old schema.

- **A change can break clients**, for example if you remove a field. AppSync then also deletes the resolver of the field. Deploy doesn't compare the schemas.
- **Deploy doesn't notice if someone changes the schema outside Notation**, because AppSync returns it in another form. The next change in your code overwrites it.
- **Create refuses an API that already has a schema.** To replace that schema, set `OverwriteExisting` to `true`.
- **Destroy leaves the schema in the API**, because AppSync can't delete one. It goes with the API.

A merged API takes its schema from its [source APIs](#source-api-association), so don't declare one for it.

## Source API association

A merged API joins the schemas of several source APIs. This adds the API above to `merged`, an `AppSyncGraphqlApi` with the `ApiType` `"MERGED"`:

```ts [infra/merged.ts]
import { AppSyncSourceApiAssociation } from "@notation/aws/resources/appsync";

export const shop = new AppSyncSourceApiAssociation("merged:shop", {
  config: {
    MergedApiIdentifier: merged.outputRef("ApiId"),
    SourceApiIdentifier: schema.outputRef("ApiId"),
    Description: "Orders and products",
    SourceApiAssociationConfig: { mergeType: "AUTO_MERGE" },
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `MergedApiIdentifier` | Required, fixed. The ID of the merged API, which must be in the account that you deploy to |
| `SourceApiIdentifier` | Required, fixed. The ID of the source API, or its ARN if another account has it |
| `Description` | Deploy can change it, but refuses to remove it |
| `SourceApiAssociationConfig` | With the `mergeType` `"AUTO_MERGE"`, AppSync also merges each later change of the source API. Defaults to `"MANUAL_MERGE"`, where someone has to start each later merge |

The outputs are `AssociationId` and `AssociationArn`.

A source API can only belong to one merged API. The merged API must allow the main `AuthenticationType` of each source API.

Create waits for the first merge, and fails with the message of AppSync if the schemas conflict. After you fix the conflict, deploy again to repeat the merge. Deploy doesn't watch later merges, so check them in AppSync.

Create refuses a source API that the merged API already has. If a create is interrupted, look in AppSync for an association that it left behind before you deploy again.

**After a delete, the merged API no longer answers for the types and fields of the source API.** The source API itself stays.

## Event API

An Event API sends messages to subscribers over WebSockets. `EventConfig` sets who can connect, publish and subscribe:

```ts [infra/events.ts]
import { AppSyncApi } from "@notation/aws/resources/appsync";

export const events = new AppSyncApi("events", {
  config: {
    ApiName: "shop-events",
    EventConfig: {
      authProviders: [{ authType: "AWS_IAM" }],
      connectionAuthModes: [{ authType: "AWS_IAM" }],
      defaultPublishAuthModes: [{ authType: "AWS_IAM" }],
      defaultSubscribeAuthModes: [{ authType: "AWS_IAM" }],
    },
  },
});
```

`ApiName` and `EventConfig` are required. `OwnerContact` and `Tags` are optional. All of them can change. The output `Dns` has the addresses of the API, and `ApiArn` is its ARN. Declare its channels with a [channel namespace](#channel-namespace).

**Destroying the API deletes its channel namespaces, data sources and API keys.**

## Access key

A client sends this key to an API that allows the authentication type `"API_KEY"`:

```ts [infra/graphql.ts]
import { AppSyncAccessKey } from "@notation/aws/resources/appsync";

export const webKey = new AppSyncAccessKey("graphql:web-key", {
  config: {
    ApiId: api.outputRef("ApiId"),
    Expires: Date.UTC(2027, 11, 1) / 1000, // <- 1 December 2027
    Description: "The web shop",
  },
});
```

The class isn't called `AppSyncApiKey`, because that name is already a type for the ID of an `AppSyncApi`.

**The key is a secret, and the state doesn't have it.** AppSync uses the key as its own ID, so the state has only the SHA-256 hash, as the output `KeyHash`. Give the key to a resource that takes a credential with `webKey.credentials.KeyValue`, or read it in the AppSync console.

| Parameter | Description |
| :--- | :--- |
| `ApiId` | Required, fixed. A GraphQL API or an Event API |
| `Expires` | Required. When the key expires, in seconds since 1970 and at a full hour. At most 365 days after the deploy that sets it |
| `Description` | Don't put the key in it |

**Set a later `Expires` and deploy before the key expires.** An expired key works again if you deploy a later `Expires` within 60 days. After that, AppSync deletes it, and deploy makes another key.

To change the key itself, declare a second one with a new ID. Move your clients to it, then remove the first. **Destroying a key locks out every client that still uses it**, so deploy and destroy ask you to approve that.

If a create is interrupted, AppSync can have made a key that Notation doesn't know. Delete each key in AppSync that nobody uses.

## Data source

A data source connects an API to a backend. `Type` names the kind of backend, and one other parameter has its settings. This one reads a DynamoDB table:

```ts [infra/graphql.ts]
import { AppSyncDataSource } from "@notation/aws/resources/appsync";

export const orders = new AppSyncDataSource("graphql:orders", {
  config: {
    ApiId: api.outputRef("ApiId"),
    DataSourceName: "orders",
    Description: "The orders table",
    Type: "AMAZON_DYNAMODB",
    DynamodbConfig: { tableName: "shop-orders", awsRegion: "eu-west-1" },
    ServiceRoleArn: "arn:aws:iam::123456789012:role/appsync-orders",
  },
});
```

`ServiceRoleArn` is a role that AppSync can assume to use the backend. Neither deploy nor AppSync checks that the role has the permissions, or that the table exists.

`MetricsConfig` can be `"ENABLED"` for a data source of a GraphQL API. An Event API refuses any value. `Type` can change in place, together with its settings.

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
    ApiId: schema.outputRef("ApiId"), // <- waits for the schema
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
  },
});
```

`Code` and `Runtime` go together. Older resolvers use `RequestMappingTemplate` and `ResponseMappingTemplate` instead. Deploy can move a resolver from one form to the other.

`Kind` is `"UNIT"` by default, which uses a single data source. Set it to `"PIPELINE"` to run up to 10 functions in order, with their IDs in `PipelineConfig.functions`. The other settings are `CachingConfig`, `MaxBatchSize`, `SyncConfig` and `MetricsConfig`.

The field has no resolver after a delete.

## Function

A function is a step that a pipeline resolver runs. Several resolvers can share it:

```ts [infra/graphql.ts]
import { AppSyncFunction } from "@notation/aws/resources/appsync";

export const loadOrder = new AppSyncFunction("graphql:load-order", {
  config: {
    ApiId: api.outputRef("ApiId"),
    FunctionName: "loadOrder",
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
  },
});
```

Give the output `FunctionId` to a resolver in `PipelineConfig.functions`. Everything except `ApiId` can change. Like a resolver, a function takes either `Code` with `Runtime`, or the two mapping templates with `FunctionVersion: "2018-05-29"`.

**Changing a function changes every resolver that uses it.** AppSync refuses to delete a function that a resolver still uses.

## API cache

A GraphQL API can have one cache, which runs on an instance that AWS bills for each hour:

```ts [infra/graphql.ts]
import { AppSyncApiCache } from "@notation/aws/resources/appsync";

export const cache = new AppSyncApiCache("graphql:cache", {
  config: {
    ApiId: api.outputRef("ApiId"),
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
    ApiId: events.outputRef("ApiId"),
    ChannelNamespaceName: "deliveries",
    PublishAuthModes: [{ authType: "AWS_IAM" }],
    SubscribeAuthModes: [{ authType: "AMAZON_COGNITO_USER_POOLS" }],
    Tags: { team: "logistics" },
  },
});
```

It applies to channels such as `/deliveries/42`. Set up each `authType` on the Event API first. Without `PublishAuthModes` or `SubscribeAuthModes`, the defaults of the API apply.

Set `CodeHandlers` to filter or change events with code. Set `HandlerConfigs` to send them to a [data source](#data-source) of the same API.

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

Then [connect it to an API](#connect-a-domain-name).

`CertificateArn` can't change, and deploy doesn't notice if it differs from your code. After a delete, AWS no longer has the domain that your DNS record points to.

## Connect a domain name

A domain name answers for one API:

```ts [infra/graphql.ts]
import { AppSyncDomainNameApiAssociation } from "@notation/aws/resources/appsync";

export const connection = new AppSyncDomainNameApiAssociation(
  "graphql:domain:api",
  {
    config: {
      DomainName: domain.outputRef("DomainName"),
      ApiId: api.outputRef("ApiId"),
    },
  },
);
```

`DomainName` is fixed, and must be in lowercase. Deploy can connect the name to another `ApiId` in place. AWS doesn't document whether requests fail during the change. A private API can't have a domain name.

Deploy waits until AppSync has connected the API, and fails with its message if it can't. The next deploy tries again. Deploy refuses a domain name that already has an API.

**The API no longer answers at the domain name after a delete.** The name and the API stay.

## Permissions

Deploy needs these permissions of `appsync`:

| Resource | Permissions |
| :--- | :--- |
| GraphQL API | `CreateGraphqlApi`, `GetGraphqlApi`, `UpdateGraphqlApi` and `DeleteGraphqlApi`, with `iam:PassRole` for the roles |
| GraphQL schema | `StartSchemaCreation` and `GetSchemaCreationStatus` |
| Source API association | `AssociateSourceGraphqlApi`, `GetSourceApiAssociation`, `ListSourceApiAssociations`, `UpdateSourceApiAssociation`, `StartSchemaMerge` and `DisassociateSourceGraphqlApi`. Some requests also need `AssociateMergedGraphqlApi` |
| Event API | `CreateApi`, `GetApi`, `UpdateApi` and `DeleteApi`, with `iam:PassRole` for the log role |
| Function | `CreateFunction`, `GetFunction`, `UpdateFunction` and `DeleteFunction` |
| Access key | `CreateApiKey`, `ListApiKeys`, `UpdateApiKey` and `DeleteApiKey` |
| Data source | `CreateDataSource`, `GetDataSource`, `UpdateDataSource` and `DeleteDataSource`, with `iam:PassRole` for `ServiceRoleArn` |
| Resolver | `CreateResolver`, `GetResolver`, `UpdateResolver` and `DeleteResolver` |
| API cache | `CreateApiCache`, `GetApiCache`, `UpdateApiCache` and `DeleteApiCache` |
| Channel namespace | `CreateChannelNamespace`, `GetChannelNamespace`, `UpdateChannelNamespace` and `DeleteChannelNamespace` |
| Domain name | `CreateDomainName`, `GetDomainName`, `UpdateDomainName` and `DeleteDomainName`. AWS also needs permission to update CloudFront distributions and describe the certificate |
| Connection of a domain name | `AssociateApi`, `GetApiAssociation` and `DisassociateApi` |
| APIs, channel namespace and domain name with `Tags` | `TagResource` and `UntagResource` |
