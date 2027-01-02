# EC2 Image Builder

EC2 Image Builder builds and tests machine images (AMIs) and container images on a schedule. These resources manage a pipeline and the parts that it is made of, and the cleanup of old images.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                     | Manages                                      | Status       |
| :------------------------------------------------------------------------ | :------------------------------------------- | :----------- |
| [`ImageBuilderComponent`](#component-and-recipe)                          | A script that installs or tests software     | **Untested** |
| [`ImageBuilderImageRecipe`](#component-and-recipe)                        | A base AMI and the components to add to it   | **Untested** |
| [`ImageBuilderContainerRecipe`](#container-recipe)                        | A Dockerfile and the components to add to it | **Untested** |
| [`ImageBuilderInfrastructureConfiguration`](#infrastructure-and-pipeline) | The EC2 instances that build and test        | **Untested** |
| [`ImageBuilderImagePipeline`](#infrastructure-and-pipeline)               | When to build which recipe                   | **Untested** |
| [`ImageBuilderWorkflow`](#workflow)                                       | The steps of a build, test or distribution   | **Untested** |
| [`ImageBuilderLifecyclePolicy`](#lifecycle-policy)                        | When to disable or delete old images         | **Untested** |

Image Builder is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-imagebuilder")
```

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/imagebuilder`.

- **Names are fixed.** Image Builder ignores the difference between upper and lower case, and between spaces, underscores and hyphens in a name.
- **AWS can't change a component, a recipe or a workflow.** Only `Tags` can change. For other changes, declare one with a new resource ID and `SemanticVersion`, use it in your pipeline, then remove the old one. Deploy only checks that it exists, and can't see whether its content differs from your code.
- **Don't put secrets in documents or scripts**, such as `Data`, `DockerfileTemplateData` or `userDataOverride`. Notation stores them in the state and shows them in plans. Read secrets from AWS Secrets Manager during the build instead.
- **Don't set `DryRun`.** AWS then only checks the request, and the deploy fails.
- **`Tags` is an object**, such as `{ team: "platform" }`. Deploy removes a tag that isn't in your code.
- **A destroy keeps the images that were built.** Delete their AMIs, snapshots and container images yourself.

## Component and recipe

This component installs nginx, and the recipe adds it to Amazon Linux:

```ts [infra/images.ts]
import { deployment } from "@notation/core";
import {
  ImageBuilderComponent,
  ImageBuilderImageRecipe,
} from "@notation/aws/resources/imagebuilder";

const { app, stage } = deployment();

const nginx = new ImageBuilderComponent("images:nginx-1.0.0", {
  config: {
    ComponentName: `${app}-${stage}-nginx`,
    SemanticVersion: "1.0.0",
    Platform: "Linux",
    Data: `
name: nginx
schemaVersion: 1.0
phases:
  - name: build
    steps:
      - name: install
        action: ExecuteBash
        inputs:
          commands:
            - dnf install -y nginx
`,
  },
});

const web = new ImageBuilderImageRecipe("images:web-1.0.0", {
  config: {
    ImageRecipeName: `${app}-${stage}-web`,
    SemanticVersion: "1.0.0",
    ParentImage:
      "ssm:/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64",
    Components: [{ componentArn: nginx.outputRef("ComponentBuildVersionArn") }],
  },
});
```

Set either `Data` or `Uri`, the S3 address of the document. AWS refuses to delete a component that a recipe uses, and a recipe that a pipeline uses.

**A component with a name and version that already exist becomes a new build of that version**, if its content is different. Deploy only manages the build that it created.

## Container recipe

A container recipe builds from a Dockerfile, and pushes the image to Amazon ECR:

```ts [infra/images.ts]
import { ImageBuilderContainerRecipe } from "@notation/aws/resources/imagebuilder";

export const api = new ImageBuilderContainerRecipe("images:api-1.0.0", {
  config: {
    ContainerRecipeName: `${app}-${stage}-api`,
    SemanticVersion: "1.0.0",
    ContainerType: "DOCKER",
    ParentImage: "amazonlinux:latest",
    Components: [{ componentArn: nginx.outputRef("ComponentBuildVersionArn") }],
    DockerfileTemplateData: `
FROM {{{ imagebuilder:parentImage }}}
{{{ imagebuilder:environments }}}
{{{ imagebuilder:components }}}
`,
    TargetRepository: { service: "ECR", repositoryName: "shop-api" },
  },
});
```

Set either `DockerfileTemplateData` or `DockerfileTemplateUri`, the S3 address of the template.

## Infrastructure and pipeline

The infrastructure configuration describes the build instances, and the pipeline builds the recipe on them every Sunday:

```ts [infra/images.ts]
import {
  ImageBuilderImagePipeline,
  ImageBuilderInfrastructureConfiguration,
} from "@notation/aws/resources/imagebuilder";

const builders = new ImageBuilderInfrastructureConfiguration(
  "images:builders",
  {
    config: {
      InfrastructureConfigurationName: `${app}-${stage}-builders`,
      InstanceProfileName: "image-builder",
      InstanceTypes: ["t3.medium"],
      InstanceMetadataOptions: { httpTokens: "required" },
    },
  },
);

export const weekly = new ImageBuilderImagePipeline("images:weekly", {
  config: {
    ImagePipelineName: `${app}-${stage}-web`,
    ImageRecipeArn: web.outputRef("ImageRecipeArn"),
    InfrastructureConfigurationArn: builders.outputRef(
      "InfrastructureConfigurationArn",
    ),
    ImageTestsConfiguration: { imageTestsEnabled: true, timeoutMinutes: 60 },
    Schedule: { scheduleExpression: "cron(0 3 ? * sun *)" },
  },
});
```

Every setting of both except the name can change. An update sends the full configuration, so a setting that you remove from your code goes back to AWS's default.

Set either `ImageRecipeArn` or `ContainerRecipeArn`. Without a `Schedule`, the pipeline builds only when you start it. Each build runs EC2 instances that AWS bills.

- **Deploy turns a disabled pipeline on again.** If `autoDisablePolicy` or a person disabled it, fix the build first, or set `Status` to `"DISABLED"` in your code.
- **Set a value yourself if each deploy plans the same change.** AWS can return a default for a setting that you left out, such as `ExecutionRole` or `Workflows`.

A destroy of a pipeline doesn't stop a build that is running.

## Workflow

A workflow replaces the steps that Image Builder runs for a build, a test or a distribution. `Type` says which. A pipeline refers to it in `Workflows`:

```ts [infra/images.ts]
import { ImageBuilderWorkflow } from "@notation/aws/resources/imagebuilder";

export const test = new ImageBuilderWorkflow("images:test-1.0.0", {
  config: {
    WorkflowName: `${app}-${stage}-test`,
    SemanticVersion: "1.0.0",
    Type: "TEST",
    Uri: "s3://shop-images/test-workflow.yml",
  },
});
```

Set either `Data` or `Uri`. As with a component, an existing name and version with different content gets a new build. AWS refuses to delete a workflow that a pipeline uses.

## Lifecycle policy

A lifecycle policy cleans up the images of a recipe. This one deletes images after 90 days, with their AMIs and snapshots, and always keeps the last 3:

```ts [infra/images.ts]
import { ImageBuilderLifecyclePolicy } from "@notation/aws/resources/imagebuilder";

export const cleanup = new ImageBuilderLifecyclePolicy("images:cleanup", {
  config: {
    LifecyclePolicyName: `${app}-${stage}-cleanup`,
    ResourceType: "AMI_IMAGE",
    ExecutionRole: "arn:aws:iam::123456789012:role/image-cleanup",
    PolicyDetails: [
      {
        action: {
          type: "DELETE",
          includeResources: { amis: true, snapshots: true },
        },
        filter: { type: "AGE", value: 90, unit: "DAYS", retainAtLeast: 3 },
      },
    ],
    ResourceSelection: {
      recipes: [{ name: `${app}-${stage}-web`, semanticVersion: "1.0.0" }],
    },
  },
});
```

**A policy with the action `"DELETE"` deletes images that your servers might still need.** It is enabled as soon as you deploy it, unless `Status` is `"DISABLED"`. `"DEPRECATE"` and `"DISABLE"` keep the images. Use `exclusionRules` to protect some of them, such as those that were launched recently.

`ResourceSelection` takes either `recipes` or a `tagMap`. `LifecyclePolicyName` and `ResourceType` are fixed, and deploy changes everything else in place. Write `ExecutionRole` as an ARN. Destroying the policy stops the cleanup, and doesn't bring deleted images back.

## Permissions

Deploy needs the permissions of `imagebuilder` to create, get and delete each resource that you declare, such as `imagebuilder:CreateComponent`, `imagebuilder:GetComponent` and `imagebuilder:DeleteComponent`. These are the additions:

| Resource                     | Permissions                                                                                                                                                                         |
| :--------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recipes                      | `imagebuilder:GetComponent` and `imagebuilder:GetImage` for the parts that they use                                                                                                 |
| Infrastructure configuration | `imagebuilder:UpdateInfrastructureConfiguration`, and `iam:GetInstanceProfile` and `iam:PassRole` for the instance profile                                                          |
| Pipeline                     | `imagebuilder:UpdateImagePipeline`, the `Get` permission of each resource that it uses, such as `imagebuilder:GetDistributionConfiguration`, and `iam:PassRole` for `ExecutionRole` |
| Lifecycle policy             | `imagebuilder:UpdateLifecyclePolicy`, and `iam:PassRole` for `ExecutionRole`                                                                                                        |
| Every resource               | `imagebuilder:TagResource` and `imagebuilder:UntagResource`                                                                                                                         |
