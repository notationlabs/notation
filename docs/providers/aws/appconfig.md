# AWS AppConfig

AWS AppConfig gives running apps their configuration and feature flags, without a new release. An application groups the configuration, a configuration profile says where it is stored, and an environment is a place to deploy it to.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                     | Manages                                      | Status       |
| :-------------------------------------------------------- | :------------------------------------------- | :----------- |
| [`AppConfigApplication`](#application)                    | A group of profiles and environments         | **Untested** |
| [`AppConfigConfigurationProfile`](#configuration-profile) | The source of a configuration                | **Untested** |
| [`AppConfigEnvironment`](#environment)                    | A target, and the alarms that stop a rollout | **Untested** |
| [`AppConfigDeploymentStrategy`](#deployment-strategy)     | The speed of a rollout                       | **Untested** |
| [`AppConfigExperimentDefinition`](#experiment-definition) | A test of a feature flag                     | **Untested** |

AppConfig is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-appconfig")
```

Import the classes from the path of the service, `@notation/aws/resources/appconfig`.

## What the resources have in common

- **Notation doesn't manage the configuration itself.** Create versions, deployments and experiment runs in your release pipeline.
- **Some parameters can't be removed.** You can change an optional parameter, but deploy refuses to remove it once it is set.
- **Deploy doesn't manage tags.** AppConfig doesn't return the ARN that the tag calls need.
- **There's no resource for an extension association.** Its parameters can hold secrets, which state would store as text.

## Application

```ts [infra/flags.ts]
import { AppConfigApplication } from "@notation/aws/resources/appconfig";

export const shop = new AppConfigApplication("flags:shop", {
  config: { Name: "shop", Description: "Flags of the web shop" },
});
```

Both parameters can change. Destroy the profiles and environments of an application with it. AWS's documentation doesn't say what happens to ones that Notation doesn't manage.

## Configuration profile

```ts [infra/flags.ts]
import { AppConfigConfigurationProfile } from "@notation/aws/resources/appconfig";

export const flags = new AppConfigConfigurationProfile("flags:profile", {
  config: {
    ApplicationId: shop.outputRef("Id"),
    Name: "flags",
    LocationUri: "hosted",
    Type: "AWS.AppConfig.FeatureFlags",
  },
});
```

`LocationUri: "hosted"` stores the configuration in AppConfig. Another source needs a `RetrievalRoleArn` that can read it. `ApplicationId`, `LocationUri` and `Type` can't change.

**The resource has no `Validators`**, because a validator can contain sensitive text and deploy can't hide it inside an object. If you add validators elsewhere, check them after deploy updates the profile, because the update might remove them.

**Destroying a profile can delete its hosted configuration versions.**

## Environment

```ts [infra/flags.ts]
import { AppConfigEnvironment } from "@notation/aws/resources/appconfig";

export const production = new AppConfigEnvironment("flags:production", {
  config: {
    ApplicationId: shop.outputRef("Id"),
    Name: "production",
    Monitors: [
      {
        AlarmArn: "arn:aws:cloudwatch:eu-west-1:123456789012:alarm:shop-errors",
        AlarmRoleArn: "arn:aws:iam::123456789012:role/appconfig-alarms",
      },
    ],
  },
});
```

AppConfig rolls back a deployment if one of these alarms goes off. `ApplicationId` can't change. To remove all alarms, set `Monitors` to `[]`.

**Destroying an environment loses its deployment history.** If deletion protection is on in the AppConfig settings of your account, AWS refuses to delete an environment or profile that an app has used recently.

## Deployment strategy

This strategy adds 20% of the targets at a time over 10 minutes, then watches the alarms for 5 more:

```ts [infra/flags.ts]
import { AppConfigDeploymentStrategy } from "@notation/aws/resources/appconfig";

export const gradual = new AppConfigDeploymentStrategy("flags:gradual", {
  config: {
    Name: "gradual",
    DeploymentDurationInMinutes: 10,
    GrowthFactor: 20,
    GrowthType: "LINEAR",
    FinalBakeTimeInMinutes: 5,
  },
});
```

`Name` and `ReplicateTo` can't change.

## Experiment definition

An experiment shows values of a feature flag to different users. The flag must already exist in the profile:

```ts [infra/flags.ts]
import { AppConfigExperimentDefinition } from "@notation/aws/resources/appconfig";

export const checkout = new AppConfigExperimentDefinition("flags:checkout", {
  config: {
    ApplicationId: shop.outputRef("Id"),
    ConfigurationProfileId: flags.outputRef("Id"),
    EnvironmentId: production.outputRef("Id"),
    Name: "short-checkout",
    FlagKey: "short_checkout",
    AudienceRule: '(eq $country "DE")',
    Control: { Weight: 50, FlagValue: { Enabled: false } },
    Treatments: [{ Weight: 50, FlagValue: { Enabled: true } }],
    Hypothesis: "A short checkout sells more",
  },
});
```

The name, flag, profile and environment can't change. AWS refuses other changes during a run.

**Destroying a definition deletes the history of its runs for good.** To keep the history, archive the definition in AppConfig instead.

## Permissions

| Resource              | Permissions of `appconfig`                                                                                          |
| :-------------------- | :------------------------------------------------------------------------------------------------------------------ |
| Application           | `CreateApplication`, `GetApplication`, `UpdateApplication`, `DeleteApplication`                                     |
| Configuration profile | `CreateConfigurationProfile`, `GetConfigurationProfile`, `UpdateConfigurationProfile`, `DeleteConfigurationProfile` |
| Environment           | `CreateEnvironment`, `GetEnvironment`, `UpdateEnvironment`, `DeleteEnvironment`                                     |
| Deployment strategy   | `CreateDeploymentStrategy`, `GetDeploymentStrategy`, `UpdateDeploymentStrategy`, `DeleteDeploymentStrategy`         |
| Experiment definition | `CreateExperimentDefinition`, `GetExperimentDefinition`, `UpdateExperimentDefinition`, `DeleteExperimentDefinition` |

`RetrievalRoleArn` and `AlarmRoleArn` also need `iam:PassRole` on the role.
