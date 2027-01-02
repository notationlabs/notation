# AWS Systems Manager

Systems Manager stores the configuration values that your apps read, and runs commands and maintenance on servers.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`SystemsManagerParameter`](#parameter) | A value in Parameter Store | |
| [`SystemsManagerDocument`](#document) | The steps of a command or a runbook | **Untested** |
| [`SystemsManagerAssociation`](#association) | Which servers run a document, and when | **Untested** |
| [`SystemsManagerMaintenanceWindow`](#maintenance-window) | The hours in which Systems Manager can run tasks | **Untested** |
| [`SystemsManagerMaintenanceWindowTarget`](#maintenance-window-target) | The servers that the tasks of a window run on | **Untested** |
| [`SystemsManagerPatchBaseline`](#patch-baseline) | The rules for which patches a server gets | **Untested** |

> **Untested resources only follow AWS's documentation.** Try them on a stage without production servers first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still update and destroy them.

Systems Manager is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-ssm")
```

Import the classes from `@notation/aws/resources/ssm`.

## Parameter

A parameter holds a text value under a name. This one sets the largest order that a shop accepts:

```ts [infra/settings.ts]
import { SystemsManagerParameter } from "@notation/aws/resources/ssm";

export const orderLimit = new SystemsManagerParameter("order-limit", {
  config: {
    Name: "/shop/prod/order-limit",
    Type: "String",
    Value: "10",
    AllowedPattern: "^\\d+$", // <- AWS refuses a value that isn't a number
  },
});
```

To read the parameter, a Lambda function needs the permission `ssm:GetParameter` on `orderLimit.outputRef("ARN")`.

### Store a secret

A `SecureString` is encrypted with a KMS key. Pass its value from a [credential source](../../core/secrets.md#external-sources), so that the secret stays out of your code and the deployment's state:

```ts [infra/secrets.ts]
import { SystemsManagerParameter } from "@notation/aws/resources/ssm";
import { sources } from "@notation/std/resources";

const stripeKey = new sources.Env("stripe-key", {
  config: { key: "STRIPE_KEY" },
});

export const stripeParameter = new SystemsManagerParameter("stripe-key", {
  config: {
    Name: "/shop/prod/stripe-key",
    Type: "SecureString",
    Value: stripeKey.credentials.value,
  },
});
```

If you write a `Value` as plain text in the config instead, the state has a [hash](../../core/state.md#secret-values) of it. Plans and logs hide it.

### Change a parameter

Deploy changes a parameter in place, and each change of anything but `Tags` makes a new version. These changes are different:

| Change | What happens |
| :--- | :--- |
| `Name` | Deploy creates the new parameter, then deletes the old one. It asks you to approve the loss of the old value and its versions |
| `Type` | Deploy refuses it, because AWS can't change the type. Declare a parameter with another ID and name |
| `Tier` from `"Advanced"` to `"Standard"` | Deploy refuses it, because AWS can't change it back |

**Deploy can't see a new `Value` or `KeyId` that was set outside Notation.** It keeps that value until you change the parameter in your code, and then it writes the value and the key from your code. It sets any other parameter back at the next deploy.

Deploy fails if a parameter with the name already exists. It never takes over or deletes a parameter that it didn't create.

AWS needs 30 seconds after a delete before you can use the name again. If a deploy right after a destroy fails, run it again.

### Parameter reference

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. Letters, digits and `_.-`. A name with levels starts with a slash, such as `/shop/prod/limit`. It can't start with `aws` or `ssm` |
| `Type` | Required. `"String"`, `"StringList"` or `"SecureString"` |
| `Value` | Required. Up to 4 KB, or 8 KB in the advanced tier. Commas separate the entries of a `StringList` |
| `Description` | Up to 1,024 characters |
| `AllowedPattern` | A regular expression that the value must match |
| `KeyId` | The ID, ARN or alias of the KMS key of a `SecureString`. Defaults to the account's key for Systems Manager |
| `Tier` | `"Standard"` or `"Advanced"`, which AWS charges for. Defaults to `"Standard"` |
| `Tags` | Up to 50 tags as an object. A key can't start with `aws:` |

The outputs are `ARN` and `Version`, the number of the latest version.

Notation doesn't manage parameter policies, such as an expiry date, or data types other than `text`. It also has no `"Intelligent-Tiering"`, because AWS then picks the tier itself.

## Document

A document holds the steps that Systems Manager runs, such as a command for your servers or an Automation runbook. Write the steps in a file:

```json [infra/restart.json]
{
  "schemaVersion": "2.2",
  "description": "Restarts the shop",
  "mainSteps": [
    {
      "action": "aws:runShellScript",
      "name": "restart",
      "inputs": { "runCommand": ["systemctl restart shop"] }
    }
  ]
}
```

Then point `ContentFile` at the file:

```ts [infra/restart.ts]
import { SystemsManagerDocument } from "@notation/aws/resources/ssm";

export const restart = new SystemsManagerDocument("restart", {
  config: {
    Name: "shop-restart",
    DocumentType: "Command",
    ContentFile: "infra/restart.json", // <- relative to the project root
    TargetType: "/AWS::EC2::Instance",
  },
});
```

**State has no copy of the file, because a document can contain a secret.** It has the path and a SHA-256 hash of the text, with which deploy finds a change. Everyone who can read the document in AWS can still read the secret, so keep it in a [`SecureString`](#store-a-secret) and read it in a step.

### Change a document

AWS can't change a version of a document. So deploy makes a new version, waits until it is active, and then makes it the default one. Associations that use `$DEFAULT` run the new version from then on. If AWS can't make the new version, the old one stays the default.

- **A new version needs new content.** AWS can refuse a version that only differs in a setting such as `DisplayName`. Change something in the file too, such as its `description`.
- Each `VersionName` belongs to one version. If you go back to the name, content and settings of an older version, deploy makes that version the default one again.
- Deploy refuses a change of `Name`, `DocumentType` or `Requires`, because a new document would lose all versions of this one.
- Deploy refuses to remove `DisplayName`, `TargetType`, `CloudProviders` or `Attachments`, because AWS doesn't say what a version without them gets. Set another value instead.
- Deploy reads the default version. If someone else makes another version the default one, the next deploy sets it back.
- **Deploy can't see whether someone else changed the attachments.** If the document has attachments and your code has none, deploy refuses to make a new version, because it could lose them.

### Delete a document

**Deleting a document deletes all of its versions.** Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve that first. They refuse to delete a document that an [association](#association) still uses, because AWS could delete the association with it. AWS also refuses to delete a document that you share with other accounts.

Deploy fails if the account already has a document with the name. If a deploy stops while it creates a document, the next one refuses the name too. Delete the document only if that deploy made it.

### Document reference

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. 3 to 128 letters, digits and `_-.`. It can't start with a prefix that AWS reserves, such as `aws` or `amazon` |
| `DocumentType` | Required. Such as `"Command"`, `"Automation"` or `"Session"` |
| `ContentFile` | Required. A file of up to 64 KB with the whole document |
| `DocumentFormat` | `"JSON"`, `"YAML"` or `"TEXT"`. Defaults to `"JSON"` |
| `DisplayName` | Up to 1,024 letters, digits, spaces and `_.-:/` |
| `VersionName` | A name for the version, which no other version has |
| `TargetType` | What the document can run on, such as `"/AWS::EC2::Instance"`, or `"/"` for everything |
| `CloudProviders` | The clouds whose servers the document can run on |
| `Requires` | The documents that this one needs |
| `Attachments` | Up to 20 places where AWS finds the files of the document. Each has a `Key`, one entry in `Values`, and can have a `Name` |
| `Tags` | Up to 50 tags as an object |

The outputs are `DefaultVersion` and `LatestVersion`. Notation doesn't share documents, and refuses the type `ApplicationConfigurationSchema`, because AWS deletes such a document only by force.

## Association

An association runs a document on your servers, once or on a schedule. This one restarts the shop every night on each server with the tag `app: shop`:

```ts [infra/restart.ts]
import { SystemsManagerAssociation } from "@notation/aws/resources/ssm";

export const nightly = new SystemsManagerAssociation("nightly-restart", {
  config: {
    AssociationName: "shop-nightly-restart",
    Name: restart.outputRef("Name"), // <- the document
    Targets: [{ Key: "tag:app", Values: ["shop"] }],
    ScheduleExpression: "cron(0 2 * * ? *)",
    ApplyOnlyAtCronInterval: true, // <- doesn't run as soon as you deploy
    MaxErrors: "1",
  },
});
```

**Without `ApplyOnlyAtCronInterval: true`, AWS runs the document each time that deploy creates or changes the association.** AWS doesn't support the setting for a `rate()` expression.

**Notation doesn't manage `Parameters` or `TargetMaps`**, because they can hold secrets that the state would store as plain text. Give the parameters default values in the document. If someone sets them outside Notation, an update keeps them, and nothing shows them in plans, logs or state. You lose them when you delete the association, so deploy and destroy ask you to approve that first.

Deploy changes an association in place, also its name and its document. It keeps settings that someone else added, and removes a setting that you remove from your code. If someone else changes the association during the update, AWS refuses the update. Then deploy again.

Deploy fails if an association with the name exists. If a deploy stops while it creates an association, the next one refuses the name too. Delete the association in State Manager only if that deploy made it.

| Parameter | Description |
| :--- | :--- |
| `AssociationName` | Required. 3 to 128 letters, digits and `_-.` |
| `Name` | Required. The name of the document, or the ARN of a document in another account |
| `DocumentVersion` | `"$DEFAULT"`, `"$LATEST"` or the number of a version |
| `Targets` | Up to 5 selectors, each with a `Key` and its `Values` |
| `ScheduleExpression` | A `cron()` or `rate()` expression. Without it, the association runs once |
| `ScheduleOffset` | 1 to 6 days to wait after the date of a `cron()` expression |
| `ApplyOnlyAtCronInterval` | Whether to run only on the schedule |
| `Duration` | The hours after which AWS cancels a run, from 1 to 24 |
| `MaxConcurrency`, `MaxErrors` | How many servers run at once, and how many errors stop the run. A number or a percentage, such as `"10%"` |
| `OutputLocation` | The S3 bucket for the output of the runs |
| `ComplianceSeverity`, `SyncCompliance` | How the results count for compliance |
| `CalendarNames` | The Change Calendars that decide when a run is allowed |
| `AlarmConfiguration` | A CloudWatch alarm that stops a run |
| `AutomationTargetParameterName`, `TargetLocations` | For a runbook. The parameter that gets each target, and the accounts and regions to run in |
| `AssociationDispatchAssumeRole` | The ARN of the role with which Systems Manager starts the runs |
| `Tags` | Up to 50 tags as an object |

The output is `AssociationId`.

## Maintenance window

A maintenance window is a schedule on which Systems Manager can run tasks on your servers. This one opens for 3 hours each Sunday:

```ts [infra/maintenance.ts]
import { SystemsManagerMaintenanceWindow } from "@notation/aws/resources/ssm";

export const sundayNight = new SystemsManagerMaintenanceWindow("sunday-night", {
  config: {
    Name: "shop-sunday-night",
    Schedule: "cron(0 2 ? * SUN *)",
    ScheduleTimezone: "Europe/London",
    Duration: 3,
    Cutoff: 1, // <- starts no new tasks in the last hour
    AllowUnassociatedTargets: false,
  },
});
```

Add the servers with a [maintenance window target](#maintenance-window-target). Notation has no resource for the tasks of a window yet. Register them with another tool, and use the output `WindowId`. **You lose the targets and tasks when you delete the window**, so deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss first.

Notation doesn't manage whether the window is enabled. An update keeps the current setting.

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. 3 to 128 letters, digits and `_-.` |
| `Schedule` | Required. A `cron()` or `rate()` expression |
| `Duration` | Required. 1 to 24 hours |
| `Cutoff` | Required. The hours before the end in which no new task starts, from 0 to 23 |
| `AllowUnassociatedTargets` | Required. Whether a task can run on servers that aren't registered as targets |
| `ScheduleTimezone` | A time zone, such as `"Europe/London"` |
| `ScheduleOffset` | 1 to 6 days to wait after the date of a `cron()` expression |
| `StartDate`, `EndDate` | The ISO 8601 times between which the window is active |
| `Description` | Up to 128 characters |
| `Tags` | Up to 50 tags as an object |

## Maintenance window target

A target names the servers that the tasks of a window can run on. This one takes every server with the tag `app: shop`:

```ts [infra/maintenance.ts]
import { SystemsManagerMaintenanceWindowTarget } from "@notation/aws/resources/ssm";

export const shopServers = new SystemsManagerMaintenanceWindowTarget(
  "shop-servers",
  {
    config: {
      WindowId: sundayNight.outputRef("WindowId"),
      ResourceType: "INSTANCE",
      Targets: [{ Key: "tag:app", Values: ["shop"] }],
      Name: "shop-servers",
    },
  },
);
```

Use the output `WindowTargetId` when you register a task with another tool.

| Parameter | Description |
| :--- | :--- |
| `WindowId` | Required. The maintenance window. Can't change |
| `ResourceType` | Required. `"INSTANCE"` or `"RESOURCE_GROUP"`. Can't change |
| `Targets` | Required. Up to 5 selectors, each with a `Key` and its `Values` |
| `Name` | 3 to 128 letters, digits and `_-.` |
| `Description` | Up to 128 characters |
| `OwnerInformation` | Up to 128 characters that AWS adds to the events of the tasks |

Deploy can change `Name`, `Description` and `OwnerInformation`, but refuses to remove them, because AWS would keep the old value.

**AWS refuses to delete a target that a task still uses.** Change or remove the task first.

If a deploy stops while it creates a target, AWS might have registered it although Notation has no record of it. Look at the targets of the window before you deploy again, and remove the one that you don't need.

## Patch baseline

A patch baseline lists the patches that Patch Manager installs on the servers of one operating system. This one approves security patches a week after their release:

```ts [infra/patches.ts]
import { SystemsManagerPatchBaseline } from "@notation/aws/resources/ssm";

export const linuxPatches = new SystemsManagerPatchBaseline("linux-patches", {
  config: {
    Name: "shop-linux",
    OperatingSystem: "AMAZON_LINUX_2023",
    ApprovalRules: {
      PatchRules: [
        {
          PatchFilterGroup: {
            PatchFilters: [{ Key: "CLASSIFICATION", Values: ["Security"] }],
          },
          ApproveAfterDays: 7,
        },
      ],
    },
  },
});
```

Notation doesn't register the baseline for a patch group or make it the default. Do that with another tool, and use the output `BaselineId`. AWS refuses to delete a baseline that is registered for a patch group, so remove the registration first.

Deploy refuses a change of `OperatingSystem`, because AWS can't change it. Declare a new baseline instead.

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. 3 to 128 letters, digits and `_-.` |
| `OperatingSystem` | Such as `"AMAZON_LINUX_2023"` or `"UBUNTU"`. Defaults to `"WINDOWS"` |
| `ApprovalRules` | Up to 10 `PatchRules`. Each has a `PatchFilterGroup`, and can have `ApproveAfterDays` or `ApproveUntilDate`, `ComplianceLevel` and `EnableNonSecurity` |
| `GlobalFilters` | Up to 4 `PatchFilters` that limit the whole baseline |
| `ApprovedPatches`, `RejectedPatches` | Up to 50 patches each |
| `ApprovedPatchesComplianceLevel` | The severity of a missing approved patch, such as `"CRITICAL"`. Defaults to `"UNSPECIFIED"` |
| `ApprovedPatchesEnableNonSecurity` | Whether the approved patches include other updates than security updates. Defaults to `false` |
| `RejectedPatchesAction` | `"ALLOW_AS_DEPENDENCY"` or `"BLOCK"`. Defaults to `"ALLOW_AS_DEPENDENCY"` |
| `Sources` | Up to 20 other patch repositories for Linux, each with `Name`, `Products` and `Configuration` |
| `AvailableSecurityUpdatesComplianceStatus` | Windows Server only. `"COMPLIANT"` or `"NON_COMPLIANT"` for security updates that aren't approved |
| `Description` | Up to 1,024 characters |
| `Tags` | Up to 50 tags as an object |

## AWS permissions

Deploy needs these `ssm` actions for each resource that you use:

| Resource | Actions |
| :--- | :--- |
| All except the maintenance window target | `AddTagsToResource`, `ListTagsForResource`, `RemoveTagsFromResource` |
| Parameter | `PutParameter`, `GetParameter`, `DescribeParameters`, `DeleteParameter` |
| Document | `CreateDocument`, `DescribeDocument`, `GetDocument`, `UpdateDocument`, `UpdateDocumentDefaultVersion`, `DeleteDocument`, `ListAssociations` |
| Association | `CreateAssociation`, `DescribeAssociation`, `ListAssociations`, `UpdateAssociation`, `DeleteAssociation` |
| Maintenance window | `CreateMaintenanceWindow`, `GetMaintenanceWindow`, `UpdateMaintenanceWindow`, `DeleteMaintenanceWindow` |
| Maintenance window target | `RegisterTargetWithMaintenanceWindow`, `DescribeMaintenanceWindowTargets`, `UpdateMaintenanceWindowTarget`, `DeregisterTargetFromMaintenanceWindow` |
| Patch baseline | `CreatePatchBaseline`, `GetPatchBaseline`, `UpdatePatchBaseline`, `DeletePatchBaseline` |

The `AssociationDispatchAssumeRole` of an association needs `iam:PassRole` for that role. A `SecureString` with your own KMS key also needs permission to encrypt and decrypt with that key.
