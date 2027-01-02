# AWS CodePipeline

A CodePipeline pipeline runs actions in stages, such as a build, a test and then a deployment. Notation manages pipelines, webhooks that start them, and action types of your own, whose jobs run on your servers.

> **These resources are Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still destroy them, and update a pipeline.

| Class                                                 | Manages                                          | Status       |
| :---------------------------------------------------- | :----------------------------------------------- | :----------- |
| [`CodePipelinePipeline`](#pipeline)                   | The stages of a pipeline and the actions in them | **Untested** |
| [`CodePipelineCustomActionType`](#custom-action-type) | An action type for the pipelines of the account  | **Untested** |
| [`CodePipelineWebhook`](#webhook) | A URL that starts a pipeline | **Untested** |

CodePipeline is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-codepipeline")
```

Import the classes from the path of the service, `@notation/aws/resources/codepipeline`.

## Pipeline

This pipeline fetches the source code of a shop from GitHub, and then starts the CodeBuild project `shop-build`:

```ts [infra/pipeline.ts]
import { CodePipelinePipeline } from "@notation/aws/resources/codepipeline";

export const release = new CodePipelinePipeline("pipeline:release", {
  config: {
    Name: "shop-release",
    PipelineType: "V2",
    RoleArn: "arn:aws:iam::123456789012:role/shop-pipeline",
    ArtifactStore: { type: "S3", location: "shop-pipeline-artifacts" },
    Stages: [
      {
        name: "Source",
        actions: [
          {
            name: "GitHub",
            actionTypeId: {
              category: "Source",
              owner: "AWS",
              provider: "CodeStarSourceConnection",
              version: "1",
            },
            configuration: {
              ConnectionArn:
                "arn:aws:codeconnections:eu-west-2:123456789012:connection/0a1b2c3d-4e5f-6789-abcd-ef0123456789",
              FullRepositoryId: "example/shop",
              BranchName: "main",
            },
            outputArtifacts: [{ name: "source" }],
          },
        ],
      },
      {
        name: "Build",
        actions: [
          {
            name: "Build",
            actionTypeId: {
              category: "Build",
              owner: "AWS",
              provider: "CodeBuild",
              version: "1",
            },
            configuration: { ProjectName: "shop-build" },
            inputArtifacts: [{ name: "source" }],
          },
        ],
      },
    ],
  },
});
```

**CodePipeline runs a new pipeline as soon as it is created**, and this can deploy your app. The output is `PipelineArn`.

| Parameter        | Description                                                                                                                 |
| :--------------- | :-------------------------------------------------------------------------------------------------------------------------- |
| `Name`           | Required and fixed. Up to 100 letters, digits and the characters `.`, `@`, `-` and `_`                                      |
| `RoleArn`        | Required. The role that CodePipeline uses. It must exist before the pipeline                                                |
| `Stages`         | Required. 2 to 50 stages with up to 50 actions each                                                                         |
| `ArtifactStore`  | The S3 bucket for the files that actions pass on                                                                            |
| `ArtifactStores` | A bucket for each region, by the name of the region. Use it instead of `ArtifactStore` if actions run in several regions    |
| `PipelineType`   | `"V1"` or `"V2"`, which have different features and prices. You can't remove it once you have set it                        |
| `ExecutionMode`  | What happens if the pipeline starts while it is running. `"SUPERSEDED"`, `"QUEUED"` or `"PARALLEL"`. Default `"SUPERSEDED"` |
| `Triggers`       | Which pushes and pull requests start a `V2` pipeline                                                                        |
| `Variables`      | The names of values that you pass when you start a `V2` pipeline                                                            |
| `Tags`           | An object. Deploy removes a tag that isn't in your code                                                                     |

**An update cancels the running executions**, except in the mode `"PARALLEL"`. Actions that are already running finish first. An update also writes the whole pipeline, so it removes settings that someone added to the stages outside Notation. It keeps the `PipelineType` and the `Triggers` if your code doesn't set them.

Deploy only compares the members of an object that your code sets, because CodePipeline can fill in others. So it doesn't notice a setting that someone added to an action, or a trigger if your code has no `Triggers`.

**Deploy never takes over a pipeline that already exists.** It fails if the name is taken. If a deploy was interrupted during the create, the next one can fail for this reason too. Check the pipeline in CodePipeline, and delete it there only if it is yours.

Destroying the pipeline can end its running executions. The artifact bucket and the apps that it deployed stay. For a new `Name`, declare another pipeline, and then remove the old one.

A source action for CodeCommit or S3 can need an EventBridge rule to start the pipeline on a change. Notation doesn't create it with the pipeline.

### Settings that can hold a secret

Notation would store these values in its [state](../../core/state.md) as text, and they can contain secrets. So `CodePipelinePipeline` refuses them:

| Value                                                                            | What to use instead                                         |
| :------------------------------------------------------------------------------- | :---------------------------------------------------------- |
| `OAuthToken` of a GitHub source action                                           | A connection, as in the example                             |
| `EnvironmentVariables` of a CodeBuild action, and `BuildspecOverride`            | The settings of the CodeBuild project                       |
| `ParameterOverrides` of a CloudFormation action, and `Parameters` of a stack set | A file in an artifact, such as with `TemplateConfiguration` |
| `UserParameters` of a Lambda action, and `Variables`                             | Values that the function or the tool reads itself           |
| `Input` of a Step Functions action, unless `InputType` is `"FilePath"`           | A file in an artifact                                       |
| `environmentVariables` of the type `PLAINTEXT`                                   | `SECRETS_MANAGER`, with the name of a secret as `value`     |
| `defaultValue` of a variable                                                     | Pass the value when you start the pipeline                  |
| Any setting that Notation doesn't know, such as those of a custom action type    | Values that the worker reads itself                         |

If someone adds such a value to a setting that your code has, deploy finds the change without showing the value.

**Don't put a secret in `commands` or in `CustomData` of an approval.** State contains them as text.

Notation also leaves out the `blockers` of a stage.

## Custom action type

```ts [infra/pipeline.ts]
import { CodePipelineCustomActionType } from "@notation/aws/resources/codepipeline";

export const loadTest = new CodePipelineCustomActionType("pipeline:load-test", {
  config: {
    Category: "Test",
    Provider: "LoadTest",
    Version: "1",
    ConfigurationProperties: [
      { name: "Scenario", required: true, key: true, secret: false },
    ],
    Settings: {
      entityUrlTemplate: "https://tests.example.com/{Config:Scenario}",
    },
    InputArtifactDetails: { minimumCount: 1, maximumCount: 1 },
    OutputArtifactDetails: { minimumCount: 0, maximumCount: 1 },
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `Category` | Required. `"Source"`, `"Build"`, `"Deploy"`, `"Test"`, `"Invoke"`, `"Approval"` or `"Compute"` |
| `Provider` | Required. 1 to 35 letters, digits, `-` and `_` |
| `Version` | Required. 1 to 9 letters, digits, `-` and `_` |
| `InputArtifactDetails`, `OutputArtifactDetails` | Required. `minimumCount` and `maximumCount`, from 0 to 5 |
| `ConfigurationProperties` | At most 10 properties that a pipeline sets for the action. `secret` only marks a property as secret, so there is no secret in this resource |
| `Settings` | The links that the CodePipeline console shows |

You also need a worker that asks CodePipeline for jobs of this type and runs them. Notation doesn't create it.

**AWS can't change an action type.** Deploy refuses a change of its parameters. Declare another action type with a new resource ID and `Version`, move your pipelines to it, then remove the old one. Remove it from every pipeline before you delete it, because the worker then gets no more jobs for it.

**Never use the version of a deleted action type for a different definition.** AWS only accepts the original definition for it.

Deploy only checks that the action type still exists. It doesn't compare the other parameters, and it doesn't manage tags.

## Webhook

A webhook gives you a URL. When another tool calls it, the pipeline starts. This one only accepts calls from one network:

```ts [infra/pipeline.ts]
import { CodePipelineWebhook } from "@notation/aws/resources/codepipeline";

export const buildServer = new CodePipelineWebhook("shop:build-server", {
  config: {
    WebhookName: "shop-build-server",
    TargetPipeline: "shop",
    TargetAction: "Source", // ← the name of the source action
    Filters: [{ jsonPath: "$.branch", matchEquals: "main" }],
    Authentication: "IP",
    AuthenticationConfiguration: { AllowedIPRange: "203.0.113.0/24" },
    Tags: {}, // ← required
  },
});
```

**`GITHUB_HMAC` doesn't work here.** It needs `SecretToken`, which Notation would store as plain text, so deploy refuses this token. For GitHub, use a connection, as in the example of the [pipeline](#pipeline). With `"UNAUTHENTICATED"` and an empty `AuthenticationConfiguration`, **anyone who knows the URL can start the pipeline**.

- Copy the URL from AWS, because Notation has no output for it. Notation doesn't register the webhook at GitHub or another host.
- All `Filters` must match a call before the pipeline starts.
- `WebhookName` can't change.
- Deploy reads the webhook first and refuses one that already exists. If someone else creates the same webhook between this read and the create, deploy overwrites it.

**Destroying a webhook loses its URL.** A new webhook gets another URL, also if it has the same name.

## Permissions

Deploy needs these permissions of `codepipeline`:

| Class                          | Permissions                                                                                                                |
| :----------------------------- | :------------------------------------------------------------------------------------------------------------------------- |
| `CodePipelinePipeline`         | `CreatePipeline`, `GetPipeline`, `UpdatePipeline`, `DeletePipeline`, `ListTagsForResource`, `TagResource`, `UntagResource` |
| `CodePipelineCustomActionType` | `CreateCustomActionType`, `ListActionTypes`, `DeleteCustomActionType`                                                      |
| `CodePipelineWebhook` | `PutWebhook`, `ListWebhooks`, `DeleteWebhook`, `TagResource`, `UntagResource` |

A pipeline also needs `iam:PassRole` for each role that your code names.
