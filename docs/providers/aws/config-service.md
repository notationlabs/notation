# AWS Config

AWS Config records how your resources are configured. These resources let another account collect that data, and connect AWS Config to Azure or Google Cloud.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                             | Manages                                             | Status       |
| :---------------------------------------------------------------- | :-------------------------------------------------- | :----------- |
| [`AWSConfigAggregationAuthorization`](#aggregation-authorization) | Permission for another account to collect your data | **Untested** |
| [`AWSConfigConnector`](#connector)                                | A connection to Azure or Google Cloud               | **Untested** |

AWS Config is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-config-service")
```

Import the classes from the path of the service, `@notation/aws/resources/config-service`.

## Aggregation authorization

This lets an aggregator of the account `123456789012` in Ireland collect data from your account and region:

```ts [infra/audit.ts]
import { AWSConfigAggregationAuthorization } from "@notation/aws/resources/config-service";

export const audit = new AWSConfigAggregationAuthorization("config:audit", {
  config: {
    AuthorizedAccountId: "123456789012",
    AuthorizedAwsRegion: "eu-west-1",
  },
});
```

Only `Tags` can change. Deploy refuses an authorization that already exists. AWS keeps an existing one without an error, so if someone else creates the same authorization during the deploy, deploy takes it over.

Destroy takes the permission away from the other account.

## Connector

```ts [infra/azure.ts]
import { AWSConfigConnector } from "@notation/aws/resources/config-service";

export const azure = new AWSConfigConnector("config:azure", {
  config: {
    ConnectorConfiguration: {
      azure: {
        tenantIdentifier: "11111111-2222-3333-4444-555555555555",
        clientIdentifier: "66666666-7777-8888-9999-000000000000",
      },
    },
  },
});
```

For Google Cloud, set `gcp` with `serviceAccountEmail`, `workloadIdentityPoolProvider` and, for a project in an organization, `gcpOrganizationId`.

**AWS can't change a connector.** Only `Tags` can change. To use another configuration, declare a connector with a new resource ID. Deploy only checks that the connector exists, and can't see whether its configuration differs from your code. AWS refuses a second connector with the same configuration.

Delete the configuration recorders of a connector before you destroy it.

The first connector also creates the service-linked role `AWSServiceRoleForConfigThirdParty`.

## Permissions

| Resource                  | Permissions of `config`                                                                                |
| :------------------------ | :----------------------------------------------------------------------------------------------------- |
| Aggregation authorization | `PutAggregationAuthorization`, `DescribeAggregationAuthorizations`, `DeleteAggregationAuthorization`   |
| Connector                 | `PutConnector`, `GetConnector`, `DeleteConnector`, and `iam:CreateServiceLinkedRole` for the first one |
| Both                      | `ListTagsForResource`, `TagResource`, `UntagResource`                                                  |
