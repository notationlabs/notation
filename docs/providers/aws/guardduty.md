# AWS GuardDuty

Amazon GuardDuty watches an AWS account for threats and reports them as findings. The detector turns GuardDuty on in a region. The other resources hide findings, scan new S3 objects for malware, turn on custom detection rules, give GuardDuty lists of trusted and dangerous addresses, export the findings to S3, and watch the other accounts of an AWS organization.

> **These resources are Untested.** They only follow AWS's documentation. Try them in an account without production workloads first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                      | Manages                                             | Status       |
| :------------------------------------------------------------------------- | :-------------------------------------------------- | :----------- |
| [`GuardDutyDetector`](#detector)                                           | GuardDuty in a region, and its protections          | **Untested** |
| [`GuardDutyFilter`](#filter)                                               | Which findings to hide                              | **Untested** |
| [`GuardDutyMalwareProtectionPlan`](#malware-scans-of-s3-objects)           | Malware scans of new S3 objects                     | **Untested** |
| [`GuardDutyCustomDetectionRuleAssociation`](#rule-in-an-account)           | A detection rule in your account                    | **Untested** |
| [`GuardDutyCustomDetectionRuleOrgConfiguration`](#rule-in-an-organization) | A detection rule in the accounts of an organization | **Untested** |
| [`GuardDutyPublishingDestination`](#export-to-s3)                          | The export of findings to S3                        | **Untested** |
| [`GuardDutyIpSet`](#lists)                                                 | IP addresses that you trust                         | **Untested** |
| [`GuardDutyTrustedEntitySet`](#lists)                                      | IP addresses and domains that you trust             | **Untested** |
| [`GuardDutyThreatIntelSet`](#lists)                                        | IP addresses that are dangerous                     | **Untested** |
| [`GuardDutyThreatEntitySet`](#lists)                                       | IP addresses and domains that are dangerous         | **Untested** |
| [`GuardDutyOrganizationAdminAccount`](#administrator-of-an-organization)   | The account that administers GuardDuty              | **Untested** |
| [`GuardDutyOrganizationConfiguration`](#settings-of-an-organization)       | Which accounts turn on GuardDuty by themselves      | **Untested** |
| [`GuardDutyMember`](#member)                                               | An account whose findings the administrator sees    | **Untested** |

GuardDuty is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-guardduty")
```

Import the classes from `@notation/aws/resources/guardduty`.

## Detector

`GuardDutyDetector` is **Untested**, and deploy never replaces it, because its findings would be lost. This one turns on GuardDuty and sets two of its protections:

```ts [infra/security.ts]
import { GuardDutyDetector } from "@notation/aws/resources/guardduty";

export const detector = new GuardDutyDetector("security:detector", {
  config: {
    Enable: true,
    FindingPublishingFrequency: "ONE_HOUR",
    Features: [
      { Name: "S3_DATA_EVENTS", Status: "ENABLED" },
      {
        Name: "RUNTIME_MONITORING",
        Status: "ENABLED",
        AdditionalConfiguration: [
          { Name: "ECS_FARGATE_AGENT_MANAGEMENT", Status: "ENABLED" },
        ],
      },
    ],
  },
});
```

Pass `detector.outputRef("DetectorId")` as the `DetectorId` of the other resources.

**A region of an account can have one detector.** Deploy fails if there is one already, and doesn't take it over.

**GuardDuty turns on most protections of a new detector, and bills for them.** This includes each protection that `Features` leaves out, except for Runtime Monitoring. To keep a protection off, list it with the `Status` `"DISABLED"`. Deploy only compares and changes the protections in your code.

- `Enable: false` pauses GuardDuty and keeps the findings. Disassociate or delete all member accounts first.
- What an update does to a setting that it leaves out is: Not known. Deploy therefore refuses to remove `FindingPublishingFrequency`, a feature, or a part of one. Set the value or `Status` that you want instead.
- If GuardDuty can't turn on malware protection for EC2 on a new detector, deploy fails with the reason and keeps the detector. **Deploy reports this only once**, so look at the detector in GuardDuty before you deploy again.
- The older parameter `DataSources` isn't available. Use `Features`.

**When you remove the detector, GuardDuty deletes its findings and settings.** [Export the findings](#export-to-s3) first if you want to keep them. AWS refuses the delete while the detector has member accounts. [Malware scans of S3 objects](#malware-scans-of-s3-objects) continue.

## Filter

`GuardDutyFilter` is **Untested**, and deploy never replaces it. This filter archives findings with a low severity in the development account:

```ts [infra/security.ts]
import { GuardDutyFilter } from "@notation/aws/resources/guardduty";

export const lowSeverity = new GuardDutyFilter("security:low-severity", {
  config: {
    DetectorId: detector.outputRef("DetectorId"),
    Name: "low-severity-in-dev",
    Action: "ARCHIVE",
    FindingCriteria: {
      Criterion: {
        severity: { LessThan: 4 },
        accountId: { Equals: ["123456789012"] },
      },
    },
  },
});
```

**With `"ARCHIVE"`, GuardDuty hides each new finding that matches.** A filter that matches too much can hide a real threat. `"NOOP"` only saves the filter. A finding has to match every condition.

| Parameter             | Description                                                                                                                                    |
| :-------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------- |
| `DetectorId`, `Name`  | Required. Can't change                                                                                                                         |
| `Action`              | Required. `"ARCHIVE"` or `"NOOP"`                                                                                                              |
| `FindingCriteria`     | Required. `Equals`, `NotEquals`, `GreaterThan`, `GreaterThanOrEqual`, `LessThan`, `LessThanOrEqual`, `Matches` and `NotMatches` for each field |
| `Rank`                | 1 to 100, the place in the order of the filters                                                                                                |
| `Description`, `Tags` |                                                                                                                                                |

- What an update does to a setting that it leaves out is: Not known. Deploy therefore refuses to remove `Rank` and `Description`, and sends back their live values if your code doesn't have them.
- Deploy might not notice that someone changed `Matches` or `NotMatches`, because AWS says that only the calls that write a filter have them.
- The older names of the conditions, such as `Eq`, aren't available.

Deploy refuses a filter that already exists. What AWS does if someone else creates the filter during the deploy is: Not known. When you remove the filter, GuardDuty no longer hides new findings that match it.

## Malware scans of S3 objects

`GuardDutyMalwareProtectionPlan` is **Untested**, and deploy never replaces it. GuardDuty scans each new object in the bucket. It doesn't need a detector for that:

```ts [infra/security.ts]
import { GuardDutyMalwareProtectionPlan } from "@notation/aws/resources/guardduty";

export const uploads = new GuardDutyMalwareProtectionPlan("security:uploads", {
  config: {
    Role: "arn:aws:iam::123456789012:role/guardduty-scan",
    ProtectedResource: {
      S3Bucket: { BucketName: "shop-uploads", ObjectPrefixes: ["incoming/"] },
    },
    Actions: { Tagging: { Status: "ENABLED" } },
  },
});
```

- Without `ObjectPrefixes`, GuardDuty scans every new object. You can list up to five.
- `Tagging` adds the result of the scan to the object as a tag. GuardDuty doesn't delete or block an object, so let your bucket policy or your code check the tag.
- The bucket can't change. Declare another plan with a new resource ID instead.
- What an update does to `Actions` if it leaves them out is: Not known. Deploy therefore refuses to remove them. Set the `Status` to `"DISABLED"` instead.

Deploy waits until the plan works, and fails with the reason if GuardDuty reports an error. It keeps the plan in its state, and the next deploy sends the settings again. **GuardDuty might not report a role that you delete or change later**, so test a scan after such a change.

When you remove the plan, GuardDuty stops scanning new objects. The bucket, its objects and their tags stay.

## Rule in an account

AWS writes the custom detection rules and keeps them in a catalog. A rule does nothing until you turn it on:

```ts [infra/security.ts]
import { GuardDutyCustomDetectionRuleAssociation } from "@notation/aws/resources/guardduty";

export const rule = new GuardDutyCustomDetectionRuleAssociation("rule", {
  config: {
    RuleId: "<ID of a rule in the catalog>",
    Mode: "DRY_RUN",
    Tags: { team: "security" },
  },
});
```

| `Mode`      | What a match does                                                                                                |
| :---------- | :--------------------------------------------------------------------------------------------------------------- |
| `"DRY_RUN"` | Counts in a CloudWatch metric. **AWS ends a dry run after 14 days**, and the next deploy then starts another one |
| `"LIVE"`    | Creates a finding. It doesn't end                                                                                |

`Mode` and `Tags` can change, but not `RuleId`. Deploy removes a tag that isn't in your code. When you remove the resource, GuardDuty stops using the rule.

In an AWS organization, a member account can't turn on a rule for itself. Use the next resource in the administrator account.

## Rule in an organization

This turns on a rule in the accounts that you list. Deploy it in the account that is the delegated administrator of GuardDuty:

```ts [infra/security.ts]
import { GuardDutyCustomDetectionRuleOrgConfiguration } from "@notation/aws/resources/guardduty";

export const orgRule = new GuardDutyCustomDetectionRuleOrgConfiguration(
  "org-rule",
  {
    config: {
      RuleId: "<ID of a rule in the catalog>",
      Mode: "LIVE",
      IncludeAccountIds: ["123456789012"],
    },
  },
);
```

Set `IncludeAccountIds` or `ExcludeAccountIds`, but not both. **Without either, the rule applies to the whole organization**, and to accounts that join later. This also happens when you remove the list from your code.

Only the lists can change. A change of `Mode` needs another configuration, so remove this one, deploy, and then add one in the new mode. Deploy fails if the rule already has a configuration in that mode.

A dry run ends 14 days after the last change, as above.

**When you remove the configuration, the rule stays on in the accounts that have it.** Turn it off there in GuardDuty. If GuardDuty still works on an earlier change, it refuses the delete. Run the command again later.

## Export to S3

This exports the findings of a detector to a bucket, encrypted with a KMS key:

```ts [infra/security.ts]
import { GuardDutyPublishingDestination } from "@notation/aws/resources/guardduty";

export const findings = new GuardDutyPublishingDestination("findings", {
  config: {
    DetectorId: "12abc34d567e8fa901bc2d34e56789f0",
    DestinationType: "S3",
    DestinationProperties: {
      DestinationArn: "arn:aws:s3:::shop-findings",
      KmsKeyArn:
        "arn:aws:kms:eu-west-1:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab",
    },
  },
});
```

The bucket and the key must be in the same region. Their policies must let GuardDuty write to the bucket and create data keys. If `DestinationArn` ends with a prefix, the prefix must already exist.

Only `DestinationProperties` can change. Deploy doesn't manage the tags of the export.

**Deploy doesn't check that the export works.** GuardDuty tests the bucket and the key later, so look at the status of the export in GuardDuty after you deploy.

When you remove the resource, the export stops and the findings in the bucket stay. **Don't delete the export or its detector outside Notation.** AWS doesn't document how GuardDuty reports a missing export, so a later deploy or destroy can fail.

## Lists

GuardDuty makes no findings for an address on a trusted list, and makes findings for an address on a threat list. This trusts the addresses of your offices, which are in a file in S3:

```ts [infra/security.ts]
import { GuardDutyIpSet } from "@notation/aws/resources/guardduty";

export const offices = new GuardDutyIpSet("offices", {
  config: {
    DetectorId: "12abc34d567e8fa901bc2d34e56789f0",
    Name: "offices",
    Format: "TXT",
    Location: "https://s3.amazonaws.com/shop-security/offices.txt",
    Activate: true,
  },
});
```

The four classes take the same parameters:

| Parameter             | Description                                                                                              |
| :-------------------- | :------------------------------------------------------------------------------------------------------- |
| `DetectorId`          | Required. Can't change                                                                                   |
| `Name`                | Required. The name that findings show                                                                    |
| `Format`              | Required. `"TXT"`, `"STIX"`, `"OTX_CSV"`, `"ALIEN_VAULT"`, `"PROOF_POINT"` or `"FIRE_EYE"`. Can't change |
| `Location`            | Required. The URL of the file in S3, which is at most 35 MB                                              |
| `Activate`            | Required. `false` keeps the list, but GuardDuty doesn't use it                                           |
| `ExpectedBucketOwner` | The account that owns the bucket. Once set, it can't be removed                                          |

A detector can have one trusted list of each kind, and six threat lists of each kind.

**Deploy doesn't check that GuardDuty uses the list.** Activation usually takes up to 15 minutes, and sometimes 40. Look at the status in GuardDuty after you deploy, because a file with an error isn't used. Deploy also can't see whether someone turned a list on or off.

**GuardDuty doesn't notice a change of the file.** Activate the list again in GuardDuty, or upload the file under another name and change `Location`.

Deploy doesn't manage the tags of a list. Wait until a list is active or inactive before you destroy it. The file in S3 stays. In an AWS organization, only the administrator account can manage the lists, and they also apply to the member accounts.

## Administrator of an organization

One account of an AWS organization can administer GuardDuty for the others. Deploy this with the management account of the organization, in each region that you use:

```ts [infra/organization.ts]
import { GuardDutyOrganizationAdminAccount } from "@notation/aws/resources/guardduty";

export const admin = new GuardDutyOrganizationAdminAccount("guardduty:admin", {
  config: { AdminAccountId: "123456789012" },
});
```

The account must belong to the organization. **This can turn on GuardDuty in that account**, which AWS charges for. Deploy waits until GuardDuty reports the administrator as enabled.

Deploy fails if the organization has an administrator in the region, and refuses to change `AdminAccountId`. To move to another account:

1. In the old administrator account, change each `"ALL"` in the [settings of the organization](#settings-of-an-organization) to `"NEW"` or `"NONE"`, and deploy.
2. Remove the [members](#member), and deploy.
3. Remove `GuardDutyOrganizationAdminAccount`, and deploy with the management account. Deploy waits until GuardDuty no longer lists the administrator.
4. Declare the new administrator.

The old account stays registered as a delegated administrator in AWS Organizations. Remove it there if you need to.

## Settings of an organization

Deploy this with the administrator account. It says which accounts turn on GuardDuty and its protections by themselves:

```ts [infra/security.ts]
import { GuardDutyOrganizationConfiguration } from "@notation/aws/resources/guardduty";

export const organization = new GuardDutyOrganizationConfiguration(
  "security:organization",
  {
    config: {
      DetectorId: detector.outputRef("DetectorId"),
      AutoEnableOrganizationMembers: "NEW",
      Features: [{ Name: "S3_DATA_EVENTS", AutoEnable: "NEW" }],
    },
  },
);
```

| Value    | Accounts                                                             |
| :------- | :------------------------------------------------------------------- |
| `"ALL"`  | All accounts, also the ones that exist. AWS charges for each of them |
| `"NEW"`  | Accounts that join later                                             |
| `"NONE"` | None. GuardDuty stays on where it is on                              |

- `AutoEnableOrganizationMembers` is required. A change can take up to 24 hours to reach all accounts.
- `Features` takes the same names as the [detector](#detector), without `AI_ANALYST`. GuardDuty doesn't accept `RUNTIME_MONITORING` and `EKS_RUNTIME_MONITORING` together.
- Every detector of an administrator has these settings. **Deploy fails if someone else turned on a setting that your code would change.** Deploy the current value first, and then change it.
- An update sends back the features that your code leaves out. Deploy refuses to remove a feature from your code. Set its `AutoEnable` to the value that you want instead.
- If GuardDuty returns both kinds of runtime monitoring, an update can send only one of them. What happens to the other one is: Not known. Set the one that you use in `Features`.
- The older parameters `AutoEnable` and `DataSources` aren't available.

**When you remove the resource, the settings stay as they are**, and new accounts can still turn on GuardDuty. To stop that, deploy `"NONE"` first.

## Member

This adds an account to the detector of the administrator, which then sees its findings. Deploy it with the administrator account:

```ts [infra/security.ts]
import { GuardDutyMember } from "@notation/aws/resources/guardduty";

export const payments = new GuardDutyMember("security:payments", {
  config: {
    DetectorId: detector.outputRef("DetectorId"),
    AccountId: "123456789012",
    Email: "payments@example.com",
  },
});
```

| Parameter                             | Description                                                                  |
| :------------------------------------ | :--------------------------------------------------------------------------- |
| `DetectorId`, `AccountId`, `Email`    | Required. Can't change                                                       |
| `Invite`                              | `true` sends an invitation, which an account outside your organization needs |
| `Message`, `DisableEmailNotification` | For the invitation. A later change has no effect                             |
| `Monitoring`                          | `"ENABLED"` or `"DISABLED"`. Without it, deploy leaves this as it is         |

- **An account of your organization** needs no invitation. The [settings of the organization](#settings-of-an-organization) then apply to all accounts in the request, so this can turn on GuardDuty there, which AWS charges for.
- **Any other account** has to turn on GuardDuty and accept the invitation. Deploy doesn't wait for that. The output `RelationshipStatus` is `Invited` until then, and `Enabled` once GuardDuty monitors the account.
- **With `Monitoring: "DISABLED"`, GuardDuty stops looking for threats in the account.** It works only for a member that GuardDuty already monitors, so you can't create one this way. GuardDuty refuses it while the settings of the organization are `"ALL"`.
- Deploy sends one invitation. If the account leaves later, invite it again in GuardDuty.

Deploy fails if the account is a member already, also if the settings of the organization added it. It can't see whether the email address differs from your code.

When you remove the resource, deploy disassociates the account and deletes the member. The administrator no longer sees its findings. Whether GuardDuty stays on in that account is: Not known.

## AWS permissions

The identity that deploys needs these actions of `guardduty`:

| Used for                         | Actions                                                                                                                                                                                     |
| :------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Detector                         | `CreateDetector`, `ListDetectors`, `GetDetector`, `UpdateDetector`, `DeleteDetector`, `TagResource`, `UntagResource`                                                                        |
| Filter                           | `CreateFilter`, `GetFilter`, `UpdateFilter`, `DeleteFilter`, `ListFilters`, `ListDetectors`, `TagResource`, `UntagResource`                                                                 |
| Malware scans                    | `CreateMalwareProtectionPlan`, `GetMalwareProtectionPlan`, `UpdateMalwareProtectionPlan`, `DeleteMalwareProtectionPlan`, `TagResource`, `UntagResource`, and `iam:PassRole` for the role    |
| Rule in an account               | `CreateCustomDetectionRuleAssociation`, `GetCustomDetectionRuleAssociation`, `UpdateCustomDetectionRuleAssociation`, `DeleteCustomDetectionRuleAssociation`, `TagResource`, `UntagResource` |
| Rule in an organization          | `CreateCustomDetectionRuleOrgConfiguration`, `GetCustomDetectionRuleOrgConfiguration`, `UpdateCustomDetectionRuleOrgConfiguration`, `DeleteCustomDetectionRuleOrgConfiguration`             |
| Export to S3                     | `CreatePublishingDestination`, `DescribePublishingDestination`, `UpdatePublishingDestination`, `DeletePublishingDestination`                                                                |
| Trusted IP list                  | `CreateIPSet`, `GetIPSet`, `UpdateIPSet` and `DeleteIPSet`                                                                                                                                  |
| Trusted entity list              | `CreateTrustedEntitySet`, `GetTrustedEntitySet`, `UpdateTrustedEntitySet` and `DeleteTrustedEntitySet`                                                                                      |
| Threat IP list                   | `CreateThreatIntelSet`, `GetThreatIntelSet`, `UpdateThreatIntelSet` and `DeleteThreatIntelSet`                                                                                              |
| Threat entity list               | `CreateThreatEntitySet`, `GetThreatEntitySet`, `UpdateThreatEntitySet` and `DeleteThreatEntitySet`                                                                                          |
| Administrator of an organization | `EnableOrganizationAdminAccount`, `ListOrganizationAdminAccounts` and `DisableOrganizationAdminAccount`. AWS can also ask for permissions of `organizations`                                |
| Settings of an organization      | `DescribeOrganizationConfiguration`, `UpdateOrganizationConfiguration`, `ListDetectors`                                                                                                     |
| Member                           | `CreateMembers`, `GetMembers`, `ListMembers`, `InviteMembers`, `StartMonitoringMembers`, `StopMonitoringMembers`, `DisassociateMembers`, `DeleteMembers`, `ListDetectors`                   |
