# AWS Clean Rooms ML

AWS Clean Rooms ML trains models on data that companies don't show each other. It can find people who are similar to a partner's customers, which AWS calls a lookalike audience. It can also run your own model in a [Clean Rooms](./cleanrooms.md) collaboration.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                                        | Manages                               | Status       |
| :------------------------------------------------------------------------------------------- | :------------------------------------ | :----------- |
| [`CleanRoomsMLTrainingDataset`](#training-dataset)                                           | The table to train on                 | **Untested** |
| [`CleanRoomsMLAudienceModel`](#audience-model)                                               | A trained lookalike model             | **Untested** |
| [`CleanRoomsMLConfiguredAudienceModel`](#configured-audience-model)                          | How partners can use the model        | **Untested** |
| [`CleanRoomsMLAudienceGenerationJob`](#audience-generation-job)                              | A lookalike audience                  | **Untested** |
| [`CleanRoomsMLConfiguredModelAlgorithm`](#configured-model-algorithm)                        | The container image of your own model | **Untested** |
| [`CleanRoomsMLConfiguredModelAlgorithmAssociation`](#configured-model-algorithm-association) | Your model in a collaboration         | **Untested** |

Clean Rooms ML is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-cleanroomsml")
```

Import the classes from the path of the service, `@notation/aws/resources/cleanroomsml`.

## What the resources have in common

- **Most parameters can't change.** Except for a configured audience model, only `Tags` can change. For anything else, declare a resource with a new ID and a new name, then remove the old one. Deploy also can't see whether these parameters differ from your code.
- **Delete in order.** AWS refuses to delete a resource that another one uses. With `outputRef`, destroy finds the order by itself.
- `Tags` is an object, such as `{ team: "ads" }`. Deploy removes a tag that isn't in your code.

## Training dataset

```ts [infra/audience.ts]
import { CleanRoomsMLTrainingDataset } from "@notation/aws/resources/cleanroomsml";

export const visits = new CleanRoomsMLTrainingDataset("audience:visits", {
  config: {
    TrainingDatasetName: "visits",
    RoleArn: "arn:aws:iam::123456789012:role/clean-rooms-ml-read",
    TrainingData: [
      {
        type: "INTERACTIONS",
        inputConfig: {
          schema: [
            { columnName: "user_id", columnTypes: ["USER_ID"] },
            { columnName: "item_id", columnTypes: ["ITEM_ID"] },
            { columnName: "time", columnTypes: ["TIMESTAMP"] },
          ],
          dataSource: {
            glueDataSource: { databaseName: "shop", tableName: "visits" },
          },
        },
      },
    ],
  },
});
```

The dataset only points to a Glue table, so destroy keeps the data. The table needs these three columns, with the time in seconds since 1970. The role must be in your account.

## Audience model

```ts [infra/audience.ts]
import { CleanRoomsMLAudienceModel } from "@notation/aws/resources/cleanroomsml";

export const model = new CleanRoomsMLAudienceModel("audience:model", {
  config: {
    AudienceModelName: "visits-2027-01",
    TrainingDatasetArn: visits.outputRef("TrainingDatasetArn"),
    TrainingDataStartTime: new Date("2026-10-01"),
    TrainingDataEndTime: new Date("2027-01-01"),
  },
});
```

**Deploy waits until AWS has trained the model, which can take from several hours to 2 days.** AWS doesn't train the model again with new data. It recommends a new model each week.

If the training fails, later deploys fail too. Delete the failed model in the console, then deploy again. Destroy deletes the trained model.

## Configured audience model

```ts [infra/audience.ts]
import { CleanRoomsMLConfiguredAudienceModel } from "@notation/aws/resources/cleanroomsml";

export const shared = new CleanRoomsMLConfiguredAudienceModel(
  "audience:shared",
  {
    config: {
      ConfiguredAudienceModelName: "visits",
      AudienceModelArn: model.outputRef("AudienceModelArn"),
      OutputConfig: {
        destination: { s3Destination: { s3Uri: "s3://shop-audiences/out/" } },
        roleArn: "arn:aws:iam::123456789012:role/clean-rooms-ml-write",
      },
      SharedAudienceMetrics: ["NONE"],
      MinMatchingSeedSize: 1000,
    },
  },
);
```

To use a new audience model, change `AudienceModelArn`. Jobs that already run keep the old one. `ConfiguredAudienceModelName` and `ChildResourceTagOnCreatePolicy` can't change. Deploy refuses to remove `Description`, `MinMatchingSeedSize` and `AudienceSizeConfig` once they are set.

Destroy also removes the configured model from the collaborations that use it.

## Audience generation job

A job finds people who are similar to a list of users, called the seed:

```ts [infra/audience.ts]
import { CleanRoomsMLAudienceGenerationJob } from "@notation/aws/resources/cleanroomsml";

export const buyers = new CleanRoomsMLAudienceGenerationJob("audience:buyers", {
  config: {
    AudienceGenerationJobName: "buyers-2027-01",
    ConfiguredAudienceModelArn: shared.outputRef("ConfiguredAudienceModelArn"),
    SeedAudience: {
      dataSource: { s3Uri: "s3://shop-audiences/seed/buyers.jsonl" },
      roleArn: "arn:aws:iam::123456789012:role/clean-rooms-ml-read",
    },
  },
});
```

Deploy waits for the job, which can take up to 10 hours. The seed needs 500 to 500,000 users. `IncludeSeedInOutput` adds them to the result.

**The seed must be a file in S3.** The resource refuses `sqlParameters`, because AWS treats the query as sensitive, and Spark `properties`, because they can hold secrets. Deploy can't hide either inside `SeedAudience`.

**Destroying a job deletes the audience**, also for a partner who started the job on your model.

## Configured model algorithm

```ts [infra/model.ts]
import { CleanRoomsMLConfiguredModelAlgorithm } from "@notation/aws/resources/cleanroomsml";

export const churn = new CleanRoomsMLConfiguredModelAlgorithm("model:churn", {
  config: {
    ConfiguredModelAlgorithmName: "churn-1",
    RoleArn: "arn:aws:iam::123456789012:role/clean-rooms-ml-images",
    TrainingContainerConfig: {
      imageUri: "123456789012.dkr.ecr.eu-west-1.amazonaws.com/churn:train-1",
    },
    InferenceContainerConfig: {
      imageUri: "123456789012.dkr.ecr.eu-west-1.amazonaws.com/churn:infer-1",
    },
  },
});
```

The images must be in a private ECR repository and work with SageMaker AI.

**The resource refuses `arguments`**, because they can hold secrets, which Notation would store in its [state](../../core/state.md) as text. Put defaults in the image instead. Don't put a secret in `entrypoint` either.

## Configured model algorithm association

```ts [infra/model.ts]
import { CleanRoomsMLConfiguredModelAlgorithmAssociation } from "@notation/aws/resources/cleanroomsml";

export const churnInResearch =
  new CleanRoomsMLConfiguredModelAlgorithmAssociation("model:research", {
    config: {
      ConfiguredModelAlgorithmAssociationName: "churn",
      MembershipIdentifier: "11111111-2222-3333-4444-555555555555",
      ConfiguredModelAlgorithmArn: churn.outputRef(
        "ConfiguredModelAlgorithmArn",
      ),
      PrivacyConfiguration: {
        policies: {
          trainedModelExports: {
            maxSize: { unit: "GB", value: 1 },
            filesToExport: ["MODEL"],
          },
        },
      },
    },
  });
```

`PrivacyConfiguration` limits who can see the logs, metrics and exports of the model. Before the model can use a table, its owner must allow this association in the analysis rule of the table. **A new association has a new ARN**, so these rules must then change too.

## Permissions

| Resource                   | Permissions of `cleanrooms-ml`                                                                                                     |
| :------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| Training dataset           | `CreateTrainingDataset`, `GetTrainingDataset`, `DeleteTrainingDataset`                                                             |
| Audience model             | `CreateAudienceModel`, `GetAudienceModel`, `DeleteAudienceModel`                                                                   |
| Configured audience model  | `CreateConfiguredAudienceModel`, `GetConfiguredAudienceModel`, `UpdateConfiguredAudienceModel`, `DeleteConfiguredAudienceModel`    |
| Audience generation job    | `StartAudienceGenerationJob`, `GetAudienceGenerationJob`, `DeleteAudienceGenerationJob`                                            |
| Configured model algorithm | `CreateConfiguredModelAlgorithm`, `GetConfiguredModelAlgorithm`, `DeleteConfiguredModelAlgorithm`                                  |
| Association                | `CreateConfiguredModelAlgorithmAssociation`, `GetConfiguredModelAlgorithmAssociation`, `DeleteConfiguredModelAlgorithmAssociation` |

All of them also need `TagResource` and `UntagResource`. Resources with a role need `iam:PassRole` on it. The association needs `cleanrooms:PassMembership`.
