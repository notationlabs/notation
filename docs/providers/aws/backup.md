# AWS Backup

AWS Backup copies your data on a schedule and keeps the copies as recovery points. These resources manage the vaults that hold the recovery points, the schedules, the reports about them, and the tests that restore them.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                  | Manages                                   | Status       |
| :--------------------------------------------------------------------- | :---------------------------------------- | :----------- |
| [`BackupPlan`](#backup-plan)                                           | When backups run and how long they last   | **Untested** |
| [`BackupFramework`](#framework)                                        | Controls that Audit Manager checks        | **Untested** |
| [`BackupReportPlan`](#report-plan)                                     | Reports that are delivered to S3          | **Untested** |
| [`BackupRestoreTestingPlan`](#restore-testing-plan-and-selection)      | When restore tests run                    | **Untested** |
| [`BackupRestoreTestingSelection`](#restore-testing-plan-and-selection) | What a restore test restores              | **Untested** |
| [`BackupTieringConfiguration`](#tiering-configuration)                 | When backups of S3 move to a cheaper tier | **Untested** |
| [`BackupSelection`](#backup-selection)                                 | The resources that a backup plan backs up | **Untested** |
| [`BackupAccessPoint`](#backup-access-point)                            | Read-only access to a backup of S3        | **Untested** |
| [`BackupVault`](#backup-vault)                                         | A place for recovery points               | **Untested** |
| [`BackupVaultLockConfiguration`](#vault-lock)                          | A lock against early deletes              | **Untested** |
| [`BackupVaultAccessPolicy`](#vault-access-policy)                      | Who can use a vault                       | **Untested** |
| [`BackupVaultNotifications`](#vault-notifications)                     | Messages about the jobs of a vault        | **Untested** |

AWS Backup is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-backup")
```

Notation doesn't manage legal holds. Create them outside Notation. A backup plan backs up nothing until you give it a [backup selection](#backup-selection).

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/backup`.

- **Names are fixed**, except the name of a backup plan. Deploy refuses a change of a name, and fails if the name already exists in the account and region.
- **`Tags` is an object**, such as `{ team: "data" }`. Deploy removes a tag that isn't in your code. Backup selections, restore testing selections, and the lock, access policy and notifications of a vault have no tags.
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

AWS refuses to delete a plan that has backup selections. A selection that takes the plan's ID from `outputRef` is deleted first. Deleting the plan keeps its recovery points.

| Parameter                | Description                                                                            |
| :----------------------- | :------------------------------------------------------------------------------------- |
| `BackupPlanName`         | Required. The name of the plan                                                         |
| `Rules`                  | Required. Each rule has a `RuleName` and a `TargetBackupVaultName`                     |
| `AdvancedBackupSettings` | Options for a type of resource. When you remove it, deploy sends an empty list         |
| `ScanSettings`           | Malware scans, with a `ScannerRoleArn`. When you remove it, deploy sends an empty list |

Deploy needs the permissions `CreateBackupPlan`, `GetBackupPlan`, `UpdateBackupPlan`, `DeleteBackupPlan`, `ListTags`, `TagResource` and `UntagResource` of `backup`, and `iam:PassRole` for a scanner role.

## Backup selection

A backup selection says what a plan backs up, and with which role. This one picks the DynamoDB tables of one region with the tag `backup: daily`:

```ts [infra/backup.ts]
import { BackupSelection } from "@notation/aws/resources/backup";

export const dailyTables = new BackupSelection("daily:tables", {
  config: {
    BackupPlanId: daily.outputRef("BackupPlanId"),
    SelectionName: "shop-tables",
    IamRoleArn: "arn:aws:iam::123456789012:role/backup",
    Resources: ["arn:aws:dynamodb:eu-west-1:123456789012:table/*"],
    Conditions: {
      StringEquals: [
        { ConditionKey: "aws:ResourceTag/backup", ConditionValue: "daily" },
      ],
    },
  },
});
```

| Parameter                                     | Description                                                              |
| :-------------------------------------------- | :----------------------------------------------------------------------- |
| `BackupPlanId`, `SelectionName`, `IamRoleArn` | Required                                                                 |
| `Resources`, `NotResources`                   | ARNs to include and exclude. `*` can only be at the end of an ARN prefix |
| `Conditions`                                  | Tags that a resource must have. All of them must match                   |
| `ListOfTags`                                  | Tags of which one must match                                             |

**Without `Resources` and conditions, the plan backs up everything that AWS Backup supports in the account.**

**AWS can't change a selection**, so deploy refuses any change. Declare another selection with another ID, deploy, then remove the old one. Deploy can't see whether the settings in AWS differ from your code.

Destroying a selection stops later backups of its resources. The existing recovery points stay.

Deploy needs the permissions `CreateBackupSelection`, `GetBackupSelection` and `DeleteBackupSelection` of `backup`, and `iam:PassRole` for the role.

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

## Backup access point

A backup access point lets you read the objects in a backup of an S3 bucket without a restore:

```ts [infra/backup.ts]
import { BackupAccessPoint } from "@notation/aws/resources/backup";

export const inspect = new BackupAccessPoint("inspect", {
  config: {
    Name: "shop-inspect",
    RecoveryPointArn:
      "arn:aws:backup:eu-west-1:123456789012:recovery-point:1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d",
  },
});
```

**AWS keeps the recovery point while it has an access point**, even after the end of its lifecycle. **Destroying the last access point lets AWS delete the recovery point** if its lifecycle has ended. Deploy asks for approval first. Don't delete the S3 access point that AWS makes for it, because the recovery point then stays protected.

Only `Tags` can change. For a continuous backup, set the moment in `AccessPointMetadata`, as `AccessPointInTime`. `AccessPointPolicy` sets the first policy of the S3 access point. Deploy can't see whether these settings differ from your code.

A name must be unique among the S3 access points of the account and region, and AWS can refuse to reuse one soon after a delete. Deploy waits until the access point is available, and until it is gone after a destroy.

Deploy needs the permissions `CreateBackupAccessPoint`, `DescribeBackupAccessPoint`, `DeleteBackupAccessPoint`, `ListTags`, `TagResource` and `UntagResource` of `backup`, and `GetAccessPoint`, `CreateAccessPoint` and `DeleteAccessPoint` of `s3`. A policy also needs `s3:PutAccessPointPolicy`.

## Backup vault

A backup vault holds recovery points. Give its name to the rules of a [backup plan](#backup-plan):

```ts [infra/backup.ts]
import { BackupVault } from "@notation/aws/resources/backup";

export const vault = new BackupVault("vault", {
  config: {
    BackupVaultName: "shop-vault",
    EncryptionKeyArn:
      "arn:aws:kms:eu-west-1:123456789012:key/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d",
  },
});
```

**Notation never deletes recovery points.** Destroy fails while the vault has any. Delete them in AWS Backup yourself if you don't need them, then destroy the vault. Destroying an empty vault also deletes its access policy, lock and notifications, so deploy asks for approval first.

Only `Tags` can change. Deploy refuses a change of any other parameter, because a new vault would have none of the recovery points. It also can't see whether these differ from your code. Without `EncryptionKeyArn`, AWS Backup uses a key that it manages.

| Parameter | Description |
| :--- | :--- |
| `BackupVaultName` | Required. 2 to 50 letters, digits, `-` and `_` |
| `VaultType` | `"BACKUP_VAULT"` by default, `"LOGICALLY_AIR_GAPPED_BACKUP_VAULT"` or `"LOCAL_BACKUP_VAULT"` |
| `EncryptionKeyArn` | The KMS key. Required for a local vault |
| `MinRetentionDays`, `MaxRetentionDays` | Required for a logically air-gapped vault, and only allowed there. At least 7 |
| `AcceptPermanentLock` | Must be `true` for a logically air-gapped vault |
| `ApplianceArn` | The appliance of a local vault, which needs it |
| `Tags` | Tags as an object |

### Logically air-gapped vault

A logically air-gapped vault keeps backups apart from your other vaults. **It has a compliance lock from the start, which nobody can remove, not even AWS.** Nobody can delete a backup in it before the end of its retention, and you pay for the backup until then. Deploy therefore creates such a vault only when you set `AcceptPermanentLock: true`.

Notation doesn't manage the approval team of such a vault. Set the team in the AWS Backup console, and deploy leaves it alone.

### Local vault

A local vault keeps backups on an appliance of yours. Set its `ApplianceArn` and `EncryptionKeyArn`.

### Permissions for a vault

Deploy needs the permissions `CreateBackupVault`, `DescribeBackupVault`, `ListBackupVaults`, `DeleteBackupVault`, `ListTags`, `TagResource` and `UntagResource` of `backup`, and `backup-storage:MountCapsule`. For a logically air-gapped vault it needs `backup:CreateLogicallyAirGappedBackupVault`. AWS's documentation doesn't name the permission for a local vault. Your own key needs `CreateGrant`, `DescribeKey`, `RetireGrant`, `Decrypt` and `GenerateDataKey` of `kms`.

**`ListBackupVaults` matters for all four resources of a vault.** AWS Backup answers "Insufficient privileges" both for a missing permission and for a missing vault, so deploy looks for the vault in the list. Without this permission, deploy can't create a vault, and stops with that error.

## Vault lock

A vault lock refuses backups with the wrong retention, and keeps people from deleting backups early. This governance lock applies to everyone until someone with the permission removes it:

```ts [infra/backup.ts]
import { BackupVaultLockConfiguration } from "@notation/aws/resources/backup";

export const lock = new BackupVaultLockConfiguration("vault:lock", {
  config: {
    BackupVaultName: vault.outputRef("BackupVaultName"),
    MinRetentionDays: 7,
    MaxRetentionDays: 365,
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `BackupVaultName` | Required. Can't change |
| `MinRetentionDays`, `MaxRetentionDays` | 1 to 36,500 days. Without one, deploy removes that limit |
| `ChangeableForDays` | Makes a compliance lock, which becomes permanent after this many days. At least 3 |
| `AcceptPermanentLock` | Must be `true` with `ChangeableForDays` |

### Compliance lock

**A compliance lock becomes permanent, and then nobody can change or remove it, not even AWS.** Until its backups reach the end of their retention, you can't delete them or the vault, and you pay for them. Deploy makes such a lock only when you set both parameters:

```ts
ChangeableForDays: 30, // <- the days that you have to change your mind
AcceptPermanentLock: true,
```

The output `LockDate` says when the lock becomes permanent. Before that date, you can destroy the lock or change its limits. Each change sends `ChangeableForDays` again, so AWS can start to count from the beginning. After that date, deploy and destroy fail for any change to the lock. Keep the lock and its vault in your code.

Deploy refuses to turn a compliance lock into a governance lock. Before the `LockDate`, remove the resource from your code and deploy, then add it again without `ChangeableForDays`. The vault has no lock in between.

Deploy fails if the vault already has a lock. That includes each logically air-gapped vault. Destroying a lock lets people delete the backups in the vault, so deploy asks for approval first.

Deploy needs the permissions `PutBackupVaultLockConfiguration`, `DeleteBackupVaultLockConfiguration`, `DescribeBackupVault` and `ListBackupVaults` of `backup`.

## Vault access policy

An access policy says who can use a vault. This one lets another account copy its backups into the vault:

```ts [infra/backup.ts]
import { BackupVaultAccessPolicy } from "@notation/aws/resources/backup";

export const copies = new BackupVaultAccessPolicy("vault:policy", {
  config: {
    BackupVaultName: vault.outputRef("BackupVaultName"),
    Policy: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::210987654321:root" },
          Action: "backup:CopyIntoBackupVault",
          Resource: "*",
        },
      ],
    },
  },
});
```

A vault has one policy, so put all statements in `Policy`. Deploy replaces a policy that differs from your code. It ignores another order or form with the same meaning.

Deploy needs the permissions `PutBackupVaultAccessPolicy`, `GetBackupVaultAccessPolicy`, `DeleteBackupVaultAccessPolicy` and `ListBackupVaults` of `backup`.

## Vault notifications

AWS Backup can send the events of a vault to an SNS topic:

```ts [infra/backup.ts]
import { BackupVaultNotifications } from "@notation/aws/resources/backup";

export const events = new BackupVaultNotifications("vault:events", {
  config: {
    BackupVaultName: vault.outputRef("BackupVaultName"),
    SNSTopicArn: "arn:aws:sns:eu-west-1:123456789012:backups",
    BackupVaultEvents: ["BACKUP_JOB_COMPLETED", "RESTORE_JOB_COMPLETED"],
  },
});
```

The policy of the topic must let `backup.amazonaws.com` publish to it. AWS Backup doesn't check that.

For a local vault, `ReportsInS3` also sends reports about single files to a bucket. It has a `BucketName`, the `ExpectedBucketOwner`, `ResourceTypes` and optionally a `KeyPrefix`. Deploy refuses to remove `ReportsInS3`, because AWS's documentation doesn't say that an update clears it. Destroy the resource and add it again instead. If someone else set it, deploy sends it back.

Deploy needs the permissions `PutBackupVaultNotifications`, `GetBackupVaultNotifications`, `DeleteBackupVaultNotifications` and `ListBackupVaults` of `backup`.

## What a vault already has

Deploy fails if the vault already has a lock, an access policy or notifications, and never takes them over. Copy what you need into your code, remove it in AWS Backup and deploy again. **If someone else adds one in the moment between this check and the write, deploy replaces it**, because AWS Backup has no call that only creates.

If a deploy stops while it creates one of them, Notation can't tell whether AWS Backup saved it. Remove it only if that deploy created it. Then run the command again (see [Recovery](../../core/recovery.md#unfinished-creates)).
