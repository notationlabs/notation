# AWS Fault Injection Service

AWS Fault Injection Service (FIS) tests how your application handles failures, such as stopped servers. A template describes an experiment.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                            | Manages                                          | Status       |
| :--------------------------------------------------------------- | :----------------------------------------------- | :----------- |
| [`FisExperimentTemplate`](#experiment-template)                  | The actions, targets and limits of an experiment | **Untested** |
| [`FisTargetAccountConfiguration`](#target-account-configuration) | Another account that an experiment affects       | **Untested** |

FIS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-fis")
```

Import the classes from the path of the service, `@notation/aws/resources/fis`.

**Deploy never starts an experiment.** Start it in FIS. An experiment that runs continues after you change or destroy its template.

## Experiment template

This template stops one instance with the tag `chaos: allowed` for 5 minutes, and ends the experiment if an alarm goes off:

```ts [infra/chaos.ts]
import { FisExperimentTemplate } from "@notation/aws/resources/fis";

export const stopServer = new FisExperimentTemplate("fis:stop-server", {
  config: {
    Description: "Stop one server",
    RoleArn: "arn:aws:iam::123456789012:role/fis",
    StopConditions: [
      {
        source: "aws:cloudwatch:alarm",
        value: "arn:aws:cloudwatch:eu-west-1:123456789012:alarm:errors",
      },
    ],
    Targets: {
      server: {
        resourceType: "aws:ec2:instance",
        resourceTags: { chaos: "allowed" },
        selectionMode: "COUNT(1)",
      },
    },
    Actions: {
      stop: {
        actionId: "aws:ec2:stop-instances",
        parameters: { startInstancesAfterDuration: "PT5M" },
        targets: { Instances: "server" },
      },
    },
  },
});
```

All parameters can change. Deploy refuses to remove `Targets`, `ExperimentOptions` and `ExperimentReportConfiguration` once they are set. To stop using targets, set `Targets` to `{}`.

- **The template is for a single account.** `ExperimentOptions` has only `emptyTargetResolutionMode`, because AWS can't change `accountTargeting` later.
- Deploy doesn't manage the tags of a template.
- State stores the parameters of an action as plain text, so don't put a secret in them.

## Target account configuration

This adds an account to a template that affects several accounts. Create that template outside Notation, with `accountTargeting` set to `multi-account`:

```ts [infra/accounts.ts]
import { FisTargetAccountConfiguration } from "@notation/aws/resources/fis";

export const staging = new FisTargetAccountConfiguration("fis:staging", {
  config: {
    ExperimentTemplateId: "EXT0123456789abcdef",
    AccountId: "210987654321",
    RoleArn: "arn:aws:iam::210987654321:role/fis-target",
    Description: "The staging account",
  },
});
```

The role is in the other account, and must trust the role of the template. `RoleArn` and `Description` can change. Deploy refuses a change of the template or the account, and fails if the template already has the account.

## Permissions

| Resource                     | Permissions of `fis`                                                                                                                         |
| :--------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------- |
| Experiment template          | `CreateExperimentTemplate`, `GetExperimentTemplate`, `UpdateExperimentTemplate`, `DeleteExperimentTemplate`, and `iam:PassRole` for the role |
| Target account configuration | `CreateTargetAccountConfiguration`, `GetTargetAccountConfiguration`, `UpdateTargetAccountConfiguration`, `DeleteTargetAccountConfiguration`  |
