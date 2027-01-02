# AWS Backup

AWS Backup copies your data on a schedule and keeps the copies as recovery points. These resources manage the schedules, the reports about them, and the tests that restore them.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                  | Manages                                   | Status       |
| :--------------------------------------------------------------------- | :---------------------------------------- | :----------- |
| [`BackupPlan`](#backup-plan)                                           | When backups run and how long they last   | **Untested** |
| [`BackupFramework`](#framework)                                        | Controls that Audit Manager checks        | **Untested** |
| [`BackupReportPlan`](#report-plan)                                     | Reports that are delivered to S3          | **Untested** |
| [`BackupRestoreTestingPlan`](#restore-testing-plan-and-selection)      | When restore tests run                    | **Untested** |
| [`BackupRestoreTestingSelection`](#restore-testing-plan-and-selection) | What a restore test restores              | **Untested** |
| [`BackupTieringConfiguration`](#tiering-configuration)                 | When backups of S3 move to a cheaper tier | **Untested** |

AWS Backup is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-backup")
```

Notation doesn't manage backup vaults, backup selections or legal holds. Create them outside Notation. A backup plan backs up nothing until you give it a backup selection.

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/backup`.

- **Names are fixed**, except the name of a backup plan. Deploy refuses a change of a name, and fails if the name already exists in the account and region.
- **`Tags` is an object**, such as `{ team: "data" }`. Deploy removes a tag that isn't in your code. Restore testing selections have no tags.
- **Deploy compares each object or list as a whole** with what AWS returns. If AWS adds a value for a setting that your code leaves out, such as the schedule of a rule, deploy finds a difference every time and updates the resource again. Add the value to your code.

## Backup plan

A backup plan has rules. Each rule sets a schedule and the vault that gets the backups:

```ts [infra/backup.ts]
import { BackupPlan } from "@notation/aws/resources/backup";

export const daily = new BackupPlan("daily", {
  config: {
    BackupPlanName: "shop-daily",
    Rules: [
      {
        RuleName: "daily",
        TargetBackupVaultName: "shop-vault",
        ScheduleExpression: "cron(0 5 ? * * *)",
        ScheduleExpressionTimezone: "Etc/UTC",
        StartWindowMinutes: 480,
        CompletionWindowMinutes: 10080,
        Lifecycle: { DeleteAfterDays: 35 },
      },
    ],
  },
});
```

An update makes a new version of the plan, and AWS keeps up to 2,000 versions. A changed rule applies to later backups. It leaves existing recovery points as they were. A backup that moves to cold storage must be kept at least 90 days after the move.

AWS refuses to delete a plan that has backup selections, so delete them first. Deleting the plan keeps its recovery points.

| Parameter                | Description                                                                            |
| :----------------------- | :------------------------------------------------------------------------------------- |
| `BackupPlanName`         | Required. The name of the plan                                                         |
| `Rules`                  | Required. Each rule has a `RuleName` and a `TargetBackupVaultName`                     |
| `AdvancedBackupSettings` | Options for a type of resource. When you remove it, deploy sends an empty list         |
| `ScanSettings`           | Malware scans, with a `ScannerRoleArn`. When you remove it, deploy sends an empty list |

Deploy needs the permissions `CreateBackupPlan`, `GetBackupPlan`, `UpdateBackupPlan`, `DeleteBackupPlan`, `ListTags`, `TagResource` and `UntagResource` of `backup`, and `iam:PassRole` for a scanner role.

## Framework

A framework is a set of controls that AWS Backup Audit Manager checks:

```ts [infra/backup.ts]
import { BackupFramework } from "@notation/aws/resources/backup";

export const audit = new BackupFramework("audit", {
  config: {
    FrameworkName: "shop_audit",
    FrameworkDescription: "Every resource is in a backup plan",
    FrameworkControls: [
      {
        ControlName: "BACKUP_RESOURCES_PROTECTED_BY_BACKUP_PLAN",
        ControlScope: { ComplianceResourceTypes: ["DynamoDB"] },
      },
    ],
  },
});
```

Deploy waits while AWS deploys or deletes the framework. The controls only check the types of resources that AWS Config records.

| Parameter              | Description                                                                                            |
| :--------------------- | :----------------------------------------------------------------------------------------------------- |
| `FrameworkName`        | Required. Starts with a letter, then letters, digits and `_`                                           |
| `FrameworkDescription` | Required, because AWS doesn't document how to clear it                                                 |
| `FrameworkControls`    | Required. Each control has a `ControlName`, and can have `ControlInputParameters` and a `ControlScope` |

The output `FrameworkArn` can go in a report plan. Deploy needs the permissions `CreateFramework`, `DescribeFramework`, `UpdateFramework`, `DeleteFramework`, `ListTags`, `TagResource` and `UntagResource` of `backup`.

## Report plan

A report plan writes reports about backup jobs or about your frameworks to an S3 bucket in the same account:

```ts [infra/backup.ts]
import { BackupReportPlan } from "@notation/aws/resources/backup";

export const compliance = new BackupReportPlan("compliance", {
  config: {
    ReportPlanName: "shop_compliance",
    ReportPlanDescription: "Compliance of the shop's backups",
    ReportDeliveryChannel: {
      S3BucketName: "shop-backup-reports",
      Formats: ["CSV"],
    },
    ReportSetting: {
      ReportTemplate: "CONTROL_COMPLIANCE_REPORT",
      FrameworkArns: [audit.outputRef("FrameworkArn").map((arn) => arn!)],
    },
  },
});
```

Deploy waits while AWS deploys or deletes the report plan. Deleting it keeps the reports in the bucket.

| Parameter               | Description                                                                                               |
| :---------------------- | :-------------------------------------------------------------------------------------------------------- |
| `ReportPlanName`        | Required. Starts with a letter, then letters, digits and `_`                                              |
| `ReportPlanDescription` | Required, because AWS doesn't document how to clear it                                                    |
| `ReportDeliveryChannel` | Required. `S3BucketName`, and optionally `S3KeyPrefix` and `Formats`, which are `CSV` and `JSON`          |
| `ReportSetting`         | Required. `ReportTemplate`, and optionally `FrameworkArns`, `Accounts`, `OrganizationUnits` and `Regions` |

Deploy needs the permissions `CreateReportPlan`, `DescribeReportPlan`, `UpdateReportPlan`, `DeleteReportPlan`, `ListTags`, `TagResource` and `UntagResource` of `backup`.

## Restore testing plan and selection

A restore testing plan sets when restore tests run and which recovery points they can use. A selection says which resources of one type they restore, and with which role:

```ts [infra/backup.ts]
import {
  BackupRestoreTestingPlan,
  BackupRestoreTestingSelection,
} from "@notation/aws/resources/backup";

export const weekly = new BackupRestoreTestingPlan("weekly", {
  config: {
    RestoreTestingPlanName: "shop_weekly",
    ScheduleExpression: "cron(0 6 ? * MON *)",
    ScheduleExpressionTimezone: "Etc/UTC",
    StartWindowHours: 24,
    RecoveryPointSelection: {
      Algorithm: "LATEST_WITHIN_WINDOW",
      IncludeVaults: ["*"],
      RecoveryPointTypes: ["SNAPSHOT"],
      SelectionWindowDays: 30,
    },
  },
});

export const tables = new BackupRestoreTestingSelection("tables", {
  config: {
    RestoreTestingPlanName: weekly.outputRef("RestoreTestingPlanName"),
    RestoreTestingSelectionName: "shop_tables",
    ProtectedResourceType: "DynamoDB",
    ProtectedResourceArns: ["*"],
    IamRoleArn: "arn:aws:iam::123456789012:role/restore-testing",
  },
});
```

The restore tests create real resources from your backups, and AWS charges for them.

AWS refuses to delete a plan that has selections. A selection that takes the plan's name from `outputRef`, as above, is deleted first.

| Parameter of the plan        | Description                                                                                          |
| :--------------------------- | :--------------------------------------------------------------------------------------------------- |
| `RestoreTestingPlanName`     | Required. Can't change                                                                               |
| `ScheduleExpression`         | Required. A cron expression                                                                          |
| `ScheduleExpressionTimezone` | Required, because AWS keeps the old value when an update leaves it out                               |
| `StartWindowHours`           | Required for the same reason. From 1 to 168                                                          |
| `RecoveryPointSelection`     | Required. `Algorithm`, `IncludeVaults`, `ExcludeVaults`, `RecoveryPointTypes`, `SelectionWindowDays` |
| `CreatorRequestId`           | A token that makes a repeated create safe. Can't change                                              |

| Parameter of the selection    | Description                                                                                  |
| :---------------------------- | :------------------------------------------------------------------------------------------- |
| `RestoreTestingPlanName`      | Required. Can't change                                                                       |
| `RestoreTestingSelectionName` | Required. Can't change                                                                       |
| `ProtectedResourceType`       | Required. Can't change                                                                       |
| `ProtectedResourceArns`       | Required. Up to 30 ARNs, or `["*"]`                                                          |
| `ProtectedResourceConditions` | Tags to match, with `["*"]` only. When you remove it, deploy sends an empty object           |
| `IamRoleArn`                  | Required. The role that restores                                                             |
| `RestoreMetadataOverrides`    | Settings of the restored resource. When you remove it, deploy sends an empty object          |
| `ValidationWindowHours`       | 0 to 168 hours to check the data before AWS deletes it. When you remove it, deploy sends `0` |
| `CreatorRequestId`            | A token that makes a repeated create safe. Can't change                                      |

AWS doesn't document whether an update accepts the empty objects of a selection with explicit ARNs.

Deploy needs the permissions `CreateRestoreTestingPlan`, `GetRestoreTestingPlan`, `UpdateRestoreTestingPlan`, `DeleteRestoreTestingPlan`, `CreateRestoreTestingSelection`, `GetRestoreTestingSelection`, `UpdateRestoreTestingSelection`, `DeleteRestoreTestingSelection`, `ListTags`, `TagResource` and `UntagResource` of `backup`, and `iam:PassRole` for the role.

## Tiering configuration

A tiering configuration moves the backups of S3 buckets to a cheaper tier after some days:

```ts [infra/backup.ts]
import { BackupTieringConfiguration } from "@notation/aws/resources/backup";

export const tiering = new BackupTieringConfiguration("tiering", {
  config: {
    TieringConfigurationName: "shop_tiering",
    BackupVaultName: "shop-vault",
    ResourceSelection: [
      {
        ResourceType: "S3",
        Resources: ["*"],
        TieringDownSettingsInDays: 90,
      },
    ],
  },
});
```

Objects that already moved stay in the cheaper tier until their backups are deleted, even after you change or delete the configuration. A vault can have one configuration, and it takes precedence over a configuration for all vaults.

| Parameter                  | Description                                                                                                         |
| :------------------------- | :------------------------------------------------------------------------------------------------------------------ |
| `TieringConfigurationName` | Required. Letters, digits and `_`                                                                                   |
| `BackupVaultName`          | Required. The name of a vault, or `*` for all vaults                                                                |
| `ResourceSelection`        | Required. Up to 5 rules, each with `ResourceType`, `Resources` and `TieringDownSettingsInDays`, which is 60 or more |

Deploy needs the permissions `CreateTieringConfiguration`, `GetTieringConfiguration`, `UpdateTieringConfiguration`, `DeleteTieringConfiguration`, `ListTags`, `TagResource` and `UntagResource` of `backup`.
