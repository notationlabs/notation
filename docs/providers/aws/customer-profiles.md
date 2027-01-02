# Amazon Connect Customer Profiles

A Customer Profiles domain joins customer data from several sources into one profile for each customer. These resources manage what the domain calculates, exports and recommends from that data.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                    | Manages                                     | Status       |
| :----------------------------------------------------------------------- | :------------------------------------------ | :----------- |
| [`CustomerProfilesCalculatedAttributeDefinition`](#calculated-attribute) | A value that is calculated for each profile | **Untested** |
| [`CustomerProfilesSegmentDefinition`](#segment)                          | A group of profiles that meet a condition   | **Untested** |
| [`CustomerProfilesEventStream`](#event-stream)                           | The export of profile events to Kinesis     | **Untested** |
| [`CustomerProfilesIntegrationWorkflow`](#integration-workflow)           | The import of data through Amazon AppFlow   | **Untested** |
| [`CustomerProfilesRecommenderSchema`](#recommender-schema-and-filter)    | The columns that recommenders can use       | **Untested** |
| [`CustomerProfilesRecommenderFilter`](#recommender-schema-and-filter)    | Which items to recommend                    | **Untested** |
| [`CustomerProfilesRecommender`](#recommender)                            | A model that recommends items               | **Untested** |

Customer Profiles is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-customer-profiles")
```

Import the classes from the path of the service, `@notation/aws/resources/customer-profiles`.

Notation has no resource for the domain itself, its object types, its layouts or its event triggers. Create them outside Notation and pass their names.

## What the resources have in common

- **The domain and the name are fixed.** Deploy refuses a change of them, and fails if the name already exists in the domain. To change a fixed parameter, declare another resource with a new ID and name, then remove the old one.
- **Deploy doesn't compare fixed parameters** with AWS, so it can't see a difference in them.
- **Only the segment and the event stream have `Tags`**, an object such as `{ team: "support" }`. AWS doesn't return the ARN that deploy needs to change the tags of the others.

## Calculated attribute

This counts the orders of each customer in the last 30 days:

```ts [infra/profiles.ts]
import { CustomerProfilesCalculatedAttributeDefinition } from "@notation/aws/resources/customer-profiles";

export const orders = new CustomerProfilesCalculatedAttributeDefinition(
  "recent-orders",
  {
    config: {
      DomainName: "shop",
      CalculatedAttributeName: "recent_orders",
      DisplayName: "Recent orders",
      Description: "Orders in the last 30 days",
      AttributeDetails: {
        Attributes: [{ Name: "OrderId" }],
        Expression: "{OrderId}",
      },
      Statistic: "COUNT",
      Conditions: { Range: { Value: 30, Unit: "DAYS" } },
    },
  },
);
```

Deploy changes `DisplayName`, `Description` and `Conditions` in place. All three are required, because AWS doesn't say what an update does when it leaves one out. A longer range doesn't include older data from before the change.

`AttributeDetails`, `Statistic`, `Filter` and `UseHistoricalData` are fixed. The attributes must come from one object type, with at most two of its fields. With `UseHistoricalData: true`, deploy waits until AWS has processed the existing data.

**Destroying the definition deletes the calculated values.** A domain can have 50 definitions.

## Segment

```ts [infra/profiles.ts]
import { CustomerProfilesSegmentDefinition } from "@notation/aws/resources/customer-profiles";

export const london = new CustomerProfilesSegmentDefinition("london", {
  config: {
    DomainName: "shop",
    SegmentDefinitionName: "london",
    DisplayName: "Customers in London",
    SegmentGroups: {
      Include: "ALL",
      Groups: [
        {
          Type: "ALL",
          Dimensions: [
            {
              ProfileAttributes: {
                Address: {
                  City: { DimensionType: "INCLUSIVE", Values: ["London"] },
                },
              },
            },
          ],
        },
      ],
    },
  },
});
```

Describe the segment with `SegmentGroups` or `SegmentSqlQuery`. `SegmentSort` sets the order of its profiles. AWS can't change a segment, so every parameter except `Tags` is fixed. Destroying a segment keeps its profiles.

## Event stream

An event stream sends an event to a Kinesis data stream when a profile is created or changes:

```ts [infra/profiles.ts]
import { CustomerProfilesEventStream } from "@notation/aws/resources/customer-profiles";

export const events = new CustomerProfilesEventStream("events", {
  config: {
    DomainName: "shop",
    EventStreamName: "shop-events",
    Uri: "arn:aws:kinesis:eu-west-1:111122223333:stream/shop-profiles",
  },
});
```

The Kinesis stream must be in the region and account of the domain. A domain can have one event stream, so remove the old one before you declare another. Every parameter except `Tags` is fixed.

## Integration workflow

A workflow creates an AppFlow flow, imports the existing records, and then keeps importing new ones:

```ts [infra/profiles.ts]
import { CustomerProfilesIntegrationWorkflow } from "@notation/aws/resources/customer-profiles";

export const contacts = new CustomerProfilesIntegrationWorkflow("contacts", {
  config: {
    DomainName: "shop",
    WorkflowType: "APPFLOW_INTEGRATION",
    ObjectTypeName: "SalesforceContact",
    RoleArn: "arn:aws:iam::111122223333:role/shop-profiles",
    IntegrationConfig: {
      AppflowIntegration: {
        FlowDefinition: {
          FlowName: "shop-contacts",
          KmsArn: "arn:aws:kms:eu-west-1:111122223333:key/shop",
          SourceFlowConfig: {
            ConnectorType: "Salesforce",
            ConnectorProfileName: "shop-salesforce",
            SourceConnectorProperties: { Salesforce: { Object: "Contact" } },
          },
          Tasks: [
            {
              TaskType: "Filter",
              SourceFields: ["Id", "Email"],
              ConnectorOperator: { Salesforce: "PROJECTION" },
            },
          ],
          TriggerConfig: {
            TriggerType: "Scheduled",
            TriggerProperties: {
              Scheduled: { ScheduleExpression: "rate(1hours)" },
            },
          },
        },
      },
    },
  },
});
```

The source can be Salesforce, ServiceNow or Marketo. Its credentials are in the AppFlow connector profile, not in your code.

**Destroying a workflow deletes the workflow and all of its resources.** Every parameter is fixed.

Deploy waits while the workflow has the status `NOT_STARTED`, `IN_PROGRESS` or `RETRY`, so a large import makes the deploy long. It fails if the workflow fails or is cancelled. It doesn't wait for a workflow that AWS has `SPLIT` into parts. If AWS no longer returns the workflow, the next deploy creates it again and repeats the import.

## Recommender schema and filter

A schema lists the columns that a recommender can use. A filter says which items it can recommend:

```ts [infra/recommend.ts]
import {
  CustomerProfilesRecommenderFilter,
  CustomerProfilesRecommenderSchema,
} from "@notation/aws/resources/customer-profiles";

export const schema = new CustomerProfilesRecommenderSchema("schema", {
  config: {
    DomainName: "shop",
    RecommenderSchemaName: "shop-items",
    Fields: {
      _catalogItem: [
        {
          TargetFieldName: "Category",
          ContentType: "STRING",
          FeatureType: "CATEGORICAL",
        },
      ],
    },
  },
});

export const filter = new CustomerProfilesRecommenderFilter("filter", {
  config: {
    DomainName: "shop",
    RecommenderFilterName: "no-gift-cards",
    RecommenderSchemaName: schema.outputRef("RecommenderSchemaName"),
    RecommenderFilterExpression:
      'EXCLUDE ItemID WHERE Items.Category IN ("gift-card")',
  },
});
```

The expression above is an example. Check its syntax in the documentation of Customer Profiles. `Fields` takes the datasets `_webAnalytics` and `_catalogItem`. Without `RecommenderSchemaName`, a filter or a recommender uses the default schema. AWS can't change a schema or a filter, so every parameter is fixed.

## Recommender

```ts [infra/recommend.ts]
import { CustomerProfilesRecommender } from "@notation/aws/resources/customer-profiles";

export const similar = new CustomerProfilesRecommender("similar", {
  config: {
    DomainName: "shop",
    RecommenderName: "similar-items",
    RecommenderRecipeName: "similar-items",
    RecommenderSchemaName: schema.outputRef("RecommenderSchemaName"),
    Description: "Items like the one in the basket",
    RecommenderConfig: {
      TrainingFrequency: 7,
      InferenceConfig: { MinProvisionedTPS: 1 },
    },
  },
});
```

**Destroying a recommender deletes the trained model.** Check its price first, because AWS provisions capacity for it.

Deploy changes `Description` and `RecommenderConfig` in place, and waits until the model is trained. Both are required. The recipe and the schema are fixed. Deploy doesn't start or stop a recommender.

Set `MinProvisionedTPS`, as above. AWS returns 1 when your code leaves it out, so deploy would find a difference every time. `TrainingFrequency` is in days, and 0 turns off automatic training. Set `IncludedColumns` or `ExcludedColumns`, but not both.

## Permissions

Deploy needs these actions of `profile` for the resources that you declare:

| Resource             | Actions                                                                                                                                                 |
| :------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Calculated attribute | `CreateCalculatedAttributeDefinition`, `GetCalculatedAttributeDefinition`, `UpdateCalculatedAttributeDefinition`, `DeleteCalculatedAttributeDefinition` |
| Segment              | `CreateSegmentDefinition`, `GetSegmentDefinition`, `DeleteSegmentDefinition`, `TagResource`, `UntagResource`                                            |
| Event stream         | `CreateEventStream`, `GetEventStream`, `DeleteEventStream`, `TagResource`, `UntagResource`                                                              |
| Integration workflow | `CreateIntegrationWorkflow`, `GetWorkflow`, `DeleteWorkflow`, and `iam:PassRole`                                                                        |
| Recommender schema   | `CreateRecommenderSchema`, `GetRecommenderSchema`, `DeleteRecommenderSchema`                                                                            |
| Recommender filter   | `CreateRecommenderFilter`, `GetRecommenderFilter`, `DeleteRecommenderFilter`                                                                            |
| Recommender          | `CreateRecommender`, `GetRecommender`, `UpdateRecommender`, `DeleteRecommender`                                                                         |
