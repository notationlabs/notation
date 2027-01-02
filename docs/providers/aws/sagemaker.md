# Amazon SageMaker AI

Amazon SageMaker AI builds, trains and hosts machine learning models. These resources manage tuning jobs, monitoring job definitions, experiments, inference routing, human review and other parts of that work.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                              | Manages                                               | Status       |
| :----------------------------------------------------------------- | :---------------------------------------------------- | :----------- |
| [`SageMakerAction`](#actions-and-contexts)                         | An action in the lineage of your models               | **Untested** |
| [`SageMakerContext`](#actions-and-contexts)                        | A context in the lineage of your models               | **Untested** |
| [`SageMakerExperiment`](#experiment)                               | A group of trials                                     | **Untested** |
| [`SageMakerAiWorkloadConfig`](#ai-workload-config)                 | Datasets and benchmark settings for performance tests | **Untested** |
| [`SageMakerHyperParameterTuningJob`](#hyperparameter-tuning-job)   | A job that searches for the best hyperparameters      | **Untested** |
| [`SageMakerImage`](#image)                                         | A custom image for SageMaker Studio                   | **Untested** |
| [`SageMakerHub`](#hub)                                             | A private collection of models and other content      | **Untested** |
| [`SageMakerHumanTaskUi`](#human-review)                            | The web page that a human reviewer works on           | **Untested** |
| [`SageMakerFlowDefinition`](#human-review)                         | When people review predictions, and who does          | **Untested** |
| [`SageMakerDataQualityJobDefinition`](#monitoring-job-definitions) | A job that checks the data that a model gets          | **Untested** |
| [`SageMakerModelBiasJobDefinition`](#monitoring-job-definitions)   | A job that checks a model for bias                    | **Untested** |
| [`SageMakerInferenceExperiment`](#inference-experiment)            | A test of a new model on the traffic of an endpoint   | **Untested** |
| [`SageMakerInferenceRouter`](#inference-router)                    | Where requests for inference go                       | **Untested** |
| [`SageMakerMlflowTrackingServer`](#mlflow-tracking-server)         | A managed MLflow server                               | **Untested** |

SageMaker AI is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-sagemaker")
```

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/sagemaker`.

- **Names are fixed.** Deploy refuses a change of a name, and fails if the name already exists in the account and region.
- **Some descriptions and settings are required.** AWS doesn't document whether an update that leaves out a setting also clears it.
- **Only settings that AWS can update can change.** The sections below say which. Deploy doesn't compare the others with the live resource.
- **`Tags` is an object**, such as `{ team: "ml" }`. Deploy removes a tag that isn't in your code.
- **Roles and other resources are set by ARN or name.** Create them outside these resources, or use the outputs of other resources.

## Actions and contexts

SageMaker AI records how your datasets, jobs and models relate to each other. An action is a step, such as an approval. A context is a group, such as a project:

```ts [infra/lineage.ts]
import { deployment } from "@notation/core";
import {
  SageMakerAction,
  SageMakerContext,
} from "@notation/aws/resources/sagemaker";

const { app, stage } = deployment();

export const approval = new SageMakerAction("sagemaker:approval", {
  config: {
    ActionName: `${app}-${stage}-approval`,
    ActionType: "Approval",
    Source: { SourceUri: "s3://models/churn/model.tar.gz" },
    Description: "Approved by the risk team",
    Status: "Completed",
    Properties: { reviewer: "risk" },
  },
});

export const churn = new SageMakerContext("sagemaker:churn", {
  config: {
    ContextName: `${app}-${stage}-churn`,
    ContextType: "Project",
    Source: {
      SourceUri: "arn:aws:sagemaker:eu-west-1:123456789012:project/churn",
    },
    Description: "Models that predict churn",
    Properties: { owner: "growth" },
  },
});
```

`Description`, `Properties` and `Tags` can change, and so can the `Status` of an action.

**Check the properties in AWS after you remove one from your code.** Deploy sends the properties that you declare, and doesn't ask AWS to remove the others. If each deploy plans the same change, AWS kept the property.

## Experiment

```ts [infra/experiments.ts]
import { SageMakerExperiment } from "@notation/aws/resources/sagemaker";

export const churn = new SageMakerExperiment("sagemaker:experiment", {
  config: {
    ExperimentName: `${app}-${stage}-churn`,
    DisplayName: "Churn",
    Description: "Models that predict churn",
  },
});
```

`DisplayName`, `Description` and `Tags` can change. AWS only deletes an experiment without trials, so delete its trials first. Deploy doesn't do this.

## AI workload config

A workload config stores the datasets and settings that performance tests of generative AI inference use:

```ts [infra/benchmarks.ts]
import { SageMakerAiWorkloadConfig } from "@notation/aws/resources/sagemaker";

export const chat = new SageMakerAiWorkloadConfig("sagemaker:chat", {
  config: {
    AIWorkloadConfigName: `${app}-${stage}-chat`,
    AIWorkloadConfigs: {
      WorkloadSpec: {
        Inline: JSON.stringify({ benchmark: { type: "aiperf" } }),
      },
    },
  },
});
```

`DatasetConfig` sets the input data in S3. Only `Tags` can change.

## Hyperparameter tuning job

A tuning job trains a model many times to find the best hyperparameters. **Deploy starts the job, and doesn't wait for it to finish.** The job, its training jobs and their cost carry on after the deploy.

Set `HyperParameterTuningJobName` and `HyperParameterTuningJobConfig`. `TrainingJobDefinition` or `TrainingJobDefinitions` sets the training jobs. `WarmStartConfig` and `Autotune` are optional. Only `Tags` can change. For other changes, declare a job with a new resource ID and name.

Deploy doesn't stop a job, so stop a running job before you destroy it. A destroy removes the record of the job and of its results from SageMaker AI. AWS keeps the training jobs, their model artifacts and the IAM role.

## Image

An image is a name for the versions of a container image that you use in SageMaker Studio:

```ts [infra/studio.ts]
import { SageMakerImage } from "@notation/aws/resources/sagemaker";

export const notebooks = new SageMakerImage("sagemaker:image", {
  config: {
    ImageName: `${app}-${stage}-notebooks`,
    DisplayName: "Notebooks",
    Description: "Python with our libraries",
    RoleArn: "arn:aws:iam::123456789012:role/sagemaker-images",
  },
});
```

`DisplayName`, `Description`, `RoleArn` and `Tags` can change. Create the versions of the image outside Notation.

**A destroy also deletes every version of the image.** The container images in Amazon ECR stay.

## Hub

A private hub shares models and other content with your teams:

```ts [infra/hub.ts]
import { SageMakerHub } from "@notation/aws/resources/sagemaker";

export const models = new SageMakerHub("sagemaker:hub", {
  config: {
    HubName: `${app}-${stage}-models`,
    HubDisplayName: "Models",
    HubDescription: "Models that teams can use",
    HubSearchKeywords: ["approved"],
  },
});
```

`HubDisplayName`, `HubDescription`, `HubSearchKeywords` and `Tags` can change. `S3StorageConfig` is fixed. Remove the content of the hub before you destroy it. Deploy doesn't do this.

## Human review

A flow definition sends predictions to people for review. A human task UI is the page that they see, written as a Liquid HTML template:

```ts [infra/review.ts]
import {
  SageMakerFlowDefinition,
  SageMakerHumanTaskUi,
} from "@notation/aws/resources/sagemaker";

export const page = new SageMakerHumanTaskUi("sagemaker:review-page", {
  config: {
    HumanTaskUiName: `${app}-${stage}-review`,
    UiTemplate: {
      Content: "<crowd-form><p>{{ task.input.text }}</p></crowd-form>",
    },
  },
});

export const review = new SageMakerFlowDefinition("sagemaker:review", {
  config: {
    FlowDefinitionName: `${app}-${stage}-review`,
    RoleArn: "arn:aws:iam::123456789012:role/sagemaker-review",
    OutputConfig: { S3OutputPath: "s3://reviews/output" },
    HumanLoopConfig: {
      HumanTaskUiArn: page.outputRef("HumanTaskUiArn").map((arn) => arn!),
      WorkteamArn:
        "arn:aws:sagemaker:eu-west-1:123456789012:workteam/private-crowd/reviewers",
      TaskTitle: "Check the answer",
      TaskDescription: "Is the answer correct?",
      TaskCount: 1,
    },
  },
});
```

Only the `Tags` of the two resources can change. For other changes, declare a new resource with a new ID and name.

## Monitoring job definitions

A job definition says how SageMaker Model Monitor checks a model. A monitoring schedule runs it. These resources don't manage schedules:

```ts [infra/monitoring.ts]
import { SageMakerDataQualityJobDefinition } from "@notation/aws/resources/sagemaker";

export const churn = new SageMakerDataQualityJobDefinition(
  "sagemaker:churn-quality",
  {
    config: {
      JobDefinitionName: `${app}-${stage}-churn-quality`,
      DataQualityAppSpecification: {
        ImageUri:
          "123456789012.dkr.ecr.eu-west-1.amazonaws.com/model-monitor:latest",
      },
      DataQualityJobInput: {
        EndpointInput: {
          EndpointName: "churn",
          LocalPath: "/opt/ml/processing/input",
        },
      },
      DataQualityJobOutputConfig: {
        MonitoringOutputs: [
          {
            S3Output: {
              S3Uri: "s3://monitoring/churn",
              LocalPath: "/opt/ml/processing/output",
            },
          },
        ],
      },
      JobResources: {
        ClusterConfig: {
          InstanceCount: 1,
          InstanceType: "ml.m5.xlarge",
          VolumeSizeInGB: 20,
        },
      },
      RoleArn: "arn:aws:iam::123456789012:role/sagemaker-monitoring",
    },
  },
);
```

`SageMakerModelBiasJobDefinition` is similar, with `ModelBiasAppSpecification`, `ModelBiasJobInput` and `ModelBiasJobOutputConfig`. Only `Tags` can change. For other changes, declare a definition with a new resource ID and name, and move your schedules to it.

## Inference experiment

An inference experiment sends a copy of the requests of an endpoint to a shadow model, so you can compare it with the current one:

```ts [infra/inference.ts]
import { SageMakerInferenceExperiment } from "@notation/aws/resources/sagemaker";

const infrastructure = {
  InfrastructureType: "RealTimeInference" as const,
  RealTimeInferenceConfig: {
    InstanceType: "ml.m5.xlarge" as const,
    InstanceCount: 1,
  },
};

export const shadow = new SageMakerInferenceExperiment("sagemaker:shadow", {
  config: {
    Name: `${app}-${stage}-shadow`,
    Type: "ShadowMode",
    Description: "Compare the new churn model",
    Schedule: {
      StartTime: new Date("2027-02-01T00:00:00Z"),
      EndTime: new Date("2027-02-08T00:00:00Z"),
    },
    RoleArn: "arn:aws:iam::123456789012:role/sagemaker-inference",
    EndpointName: "churn",
    ModelVariants: [
      {
        ModelName: "churn-1",
        VariantName: "current",
        InfrastructureConfig: infrastructure,
      },
      {
        ModelName: "churn-2",
        VariantName: "new",
        InfrastructureConfig: infrastructure,
      },
    ],
    ShadowModeConfig: {
      SourceModelVariantName: "current",
      ShadowModelVariants: [
        { ShadowModelVariantName: "new", SamplingPercentage: 10 },
      ],
    },
    DataStorageConfig: { Destination: "s3://experiments/churn" },
  },
});
```

`Schedule`, `Description`, `ModelVariants`, `ShadowModeConfig`, `DataStorageConfig` and `Tags` can change. AWS only updates an experiment that is `Created` or `Running`.

Deploy doesn't start or stop experiments. Stop a running experiment before you destroy it. If an experiment is `Cancelled`, deploy fails, so remove it from your code. A destroy removes the record of the experiment, and keeps the endpoint and its variants.

## Inference router

An inference router sends requests to endpoints, which can be in other accounts and regions:

```ts [infra/inference.ts]
import { SageMakerInferenceRouter } from "@notation/aws/resources/sagemaker";

export const chat = new SageMakerInferenceRouter("sagemaker:router", {
  config: {
    InferenceRouterName: `${app}-${stage}-chat`,
    RoutingTargets: [
      {
        Name: "chat",
        Destinations: [
          {
            ResourceArn:
              "arn:aws:sagemaker:eu-west-1:123456789012:endpoint/chat",
          },
        ],
      },
    ],
  },
});
```

`RoutingTargets` and `Tags` can change. An update replaces all the targets at once, and typically takes effect within about two minutes. SageMaker AI can accept a destination that it can't check, and requests to it then fail.

## MLflow tracking server

A tracking server records the experiments, runs and models of MLflow. AWS bills it for the time that it runs:

```ts [infra/mlflow.ts]
import { SageMakerMlflowTrackingServer } from "@notation/aws/resources/sagemaker";

export const tracking = new SageMakerMlflowTrackingServer("sagemaker:mlflow", {
  config: {
    TrackingServerName: `${app}-${stage}-tracking`,
    ArtifactStoreUri: "s3://mlflow-artifacts/tracking",
    RoleArn: "arn:aws:iam::123456789012:role/sagemaker-mlflow",
    TrackingServerSize: "Small",
    AutomaticModelRegistration: false,
    WeeklyMaintenanceWindowStart: "Sun:03:00",
    S3BucketOwnerAccountId: "123456789012",
    S3BucketOwnerVerification: true,
  },
});
```

`TrackingServerName`, `RoleArn` and `MlflowVersion` are fixed. The other settings can change.

**A destroy removes the server with the experiments, runs and registered models that it records.** Export what you need first.

## Permissions

Deploy needs the permissions of `sagemaker` to create, describe and delete each resource that you declare, such as `sagemaker:CreateHub`, `sagemaker:DescribeHub` and `sagemaker:DeleteHub`. These are the additions:

| Resource                                                                                                     | Permissions                                                          |
| :----------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------- |
| Action, context, experiment, image, hub, inference experiment, inference router, MLflow tracking server      | The update permission, such as `sagemaker:UpdateHub`                 |
| Every resource with `Tags`                                                                                   | `sagemaker:ListTags`, `sagemaker:AddTags` and `sagemaker:DeleteTags` |
| Tuning job, image, flow definition, monitoring job definitions, inference experiment, MLflow tracking server | `iam:PassRole` for the role                                          |
