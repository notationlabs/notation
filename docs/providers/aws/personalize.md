# Amazon Personalize

Amazon Personalize trains models on what your users do, and recommends items to them. A dataset group holds the data and the models of one application. You can use it in one of two ways:

- **With a domain**, `ECOMMERCE` or `VIDEO_ON_DEMAND`, a recommender trains a model for a use case that AWS has prepared and answers requests.
- **Without a domain**, a solution says how to train a model. Each training makes a solution version, and a campaign answers requests with it.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                       | Manages                                    | Status       |
| :------------------------------------------ | :----------------------------------------- | :----------- |
| [`PersonalizeDatasetGroup`](#dataset-group) | The container of an application            | **Untested** |
| [`PersonalizeSchema`](#schema-and-dataset)  | The columns of a dataset                   | **Untested** |
| [`PersonalizeDataset`](#schema-and-dataset) | The data of one type, such as interactions | **Untested** |
| [`PersonalizeEventTracker`](#event-tracker) | The ID with which your app records events  | **Untested** |
| [`PersonalizeSolution`](#solution)          | How to train a model                       | **Untested** |
| [`PersonalizeCampaign`](#campaign)          | A trained model that answers requests      | **Untested** |
| [`PersonalizeRecommender`](#recommender)    | A model for a use case of a domain         | **Untested** |
| [`PersonalizeFilter`](#filter)              | A rule for which items to recommend        | **Untested** |

Personalize is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-personalize")
```

Import the classes from the path of the service, `@notation/aws/resources/personalize`.

Notation doesn't manage the jobs that import data. It doesn't start trainings either, so a solution trains only if its automatic training is on or if you start a training yourself.

## Dataset group

```ts [infra/recommendations.ts]
import { PersonalizeDatasetGroup } from "@notation/aws/resources/personalize";

const shop = new PersonalizeDatasetGroup("shop", {
  config: { DatasetGroupName: "shop" },
});
```

To use a domain, set `Domain`. To encrypt the data with your own KMS key, set `KmsKeyArn` and a `RoleArn` that can use it. Only `Tags` can change. AWS refuses to delete a group that still has datasets, solutions or an event tracker.

## Schema and dataset

A schema lists the columns of a dataset in Avro JSON:

```ts [infra/recommendations.ts]
import {
  PersonalizeDataset,
  PersonalizeSchema,
} from "@notation/aws/resources/personalize";

const columns = new PersonalizeSchema("shop:interactions-schema", {
  config: {
    SchemaName: "shop-interactions",
    Schema: JSON.stringify({
      type: "record",
      name: "Interactions",
      namespace: "com.amazonaws.personalize.schema",
      fields: [
        { name: "USER_ID", type: "string" },
        { name: "ITEM_ID", type: "string" },
        { name: "EVENT_TYPE", type: "string" },
        { name: "TIMESTAMP", type: "long" },
      ],
      version: "1.0",
    }),
  },
});

export const interactions = new PersonalizeDataset("shop:interactions", {
  config: {
    DatasetName: "shop-interactions",
    DatasetType: "Interactions",
    DatasetGroupArn: shop.outputRef("DatasetGroupArn"),
    SchemaArn: columns.outputRef("SchemaArn"),
  },
});
```

**Destroying a dataset deletes its data**, both the imported data and the events that your app recorded. AWS refuses this while the group has a filter, and for interactions, while it has an event tracker.

A schema can't change, and has no tags. To add a column, declare a new schema and change `SchemaArn` of the dataset. The new schema must keep the old columns, and its new columns must accept `null`. AWS allows this only for datasets of users and items. The other parameters of a dataset can't change, except `Tags`.

## Event tracker

```ts [infra/recommendations.ts]
import { PersonalizeEventTracker } from "@notation/aws/resources/personalize";

export const events = new PersonalizeEventTracker("shop:events", {
  config: {
    EventTrackerName: "shop-events",
    DatasetGroupArn: shop.outputRef("DatasetGroupArn"),
  },
});
```

Your app sends the output `TrackingId` with each event. **Destroying the tracker gives up this ID**, and the events that your app then sends with it are lost. The data of the dataset stays. A dataset group can have only one event tracker. Only `Tags` can change.

## Solution

```ts [infra/recommendations.ts]
import { PersonalizeSolution } from "@notation/aws/resources/personalize";

export const forYou = new PersonalizeSolution("shop:for-you", {
  config: {
    SolutionName: "shop-for-you",
    DatasetGroupArn: shop.outputRef("DatasetGroupArn"),
    RecipeArn: "arn:aws:personalize:::recipe/aws-user-personalization-v2",
    PerformAutoTraining: true,
    SolutionConfig: {
      autoTrainingConfig: { schedulingExpression: "rate(14 days)" },
    },
  },
});
```

- **Each training costs money.** With `PerformAutoTraining`, AWS trains again on the schedule if it has new data, by default every 7 days. The parameter is required, so that you choose this yourself.
- **Destroying a solution deletes its trained versions.** AWS refuses this while a campaign uses the solution.
- `SolutionConfig` takes only `autoTrainingConfig` and `eventsConfig`. The class refuses the others, such as `hpoConfig` and `trainingDataConfig`, because AWS can't change them later.
- `PerformAutoTraining`, `PerformIncrementalUpdate`, `SolutionConfig` and `Tags` can change. Deploy refuses to remove `PerformIncrementalUpdate` and `SolutionConfig` once they are set.

## Campaign

Use the ARN of a solution version that has finished its training:

```ts [infra/recommendations.ts]
import { PersonalizeCampaign } from "@notation/aws/resources/personalize";

export const live = new PersonalizeCampaign("shop:live", {
  config: {
    CampaignName: "shop-for-you",
    SolutionVersionArn:
      "arn:aws:personalize:eu-west-1:123456789012:solution/shop-for-you/a1b2c3d4",
    MinProvisionedTPS: 1,
  },
});
```

**A campaign costs money while it exists.** `MinProvisionedTPS` sets the smallest bill. If you destroy the campaign, your app can't get its recommendations anymore, and the solution stays.

**The class refuses an ARN that ends in `$LATEST`**, with which a campaign follows the newest version. AWS might return the ARN of the real version instead, and each deploy would then update the campaign. For the same reason, leave out `syncWithLatestSolutionVersion` of `CampaignConfig`.

`CampaignName` can't change. Deploy refuses to remove `MinProvisionedTPS` and `CampaignConfig` once they are set.

## Recommender

A recommender needs a dataset group with a `Domain`:

```ts [infra/recommendations.ts]
import { PersonalizeRecommender } from "@notation/aws/resources/personalize";

const store = new PersonalizeDatasetGroup("store", {
  config: { DatasetGroupName: "store", Domain: "ECOMMERCE" },
});

export const popular = new PersonalizeRecommender("store:popular", {
  config: {
    RecommenderName: "store-popular",
    DatasetGroupArn: store.outputRef("DatasetGroupArn"),
    RecipeArn: "arn:aws:personalize:::recipe/aws-ecomm-popular-items-by-views",
    RecommenderConfig: { minRecommendationRequestsPerSecond: 1 },
  },
});
```

AWS needs data in the datasets before it can train the model, so import the data before you deploy the recommender.

**A recommender costs money while it is active, and destroying it deletes its model.** Only `RecommenderConfig` and `Tags` can change. Notation doesn't start or stop a recommender.

## Filter

```ts [infra/recommendations.ts]
import { PersonalizeFilter } from "@notation/aws/resources/personalize";

export const notBought = new PersonalizeFilter("shop:not-bought", {
  config: {
    FilterName: "shop-not-bought",
    DatasetGroupArn: shop.outputRef("DatasetGroupArn"),
    FilterExpression:
      'EXCLUDE ItemID WHERE Interactions.EVENT_TYPE IN ("purchase")',
  },
});
```

Only `Tags` can change. For another expression, declare a filter with another ID and name, and use it in your app before you remove the old one.

## Updates

AWS applies a change of a dataset, a solution, a campaign or a recommender in the background. **Deploy doesn't wait for it and doesn't report if it fails.** Until AWS has finished, it returns the old values, so another deploy can try the same change again and fail. Check the result in the AWS console.

Deploy waits until a new resource is active, except for a schema and a filter. Creating a recommender or a campaign can take long.

Deploy compares the whole of `SolutionConfig`, `CampaignConfig` and `RecommenderConfig` with what AWS returns. If a plan shows a change that you didn't make, AWS has added a default value. Add that value to your config.

## Permissions

| Resource      | Permissions of `personalize`                                                         |
| :------------ | :----------------------------------------------------------------------------------- |
| Dataset group | `CreateDatasetGroup`, `DescribeDatasetGroup`, `DeleteDatasetGroup`                   |
| Schema        | `CreateSchema`, `DescribeSchema`, `DeleteSchema`                                     |
| Dataset       | `CreateDataset`, `DescribeDataset`, `UpdateDataset`, `DeleteDataset`                 |
| Event tracker | `CreateEventTracker`, `DescribeEventTracker`, `DeleteEventTracker`                   |
| Solution      | `CreateSolution`, `DescribeSolution`, `UpdateSolution`, `DeleteSolution`             |
| Campaign      | `CreateCampaign`, `DescribeCampaign`, `UpdateCampaign`, `DeleteCampaign`             |
| Recommender   | `CreateRecommender`, `DescribeRecommender`, `UpdateRecommender`, `DeleteRecommender` |
| Filter        | `CreateFilter`, `DescribeFilter`, `DeleteFilter`                                     |

All of them except the schema also need `ListTagsForResource`, `TagResource` and `UntagResource`. A dataset group with a `RoleArn` needs `iam:PassRole` for that role.
