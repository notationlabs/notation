# AWS GuardDuty

Amazon GuardDuty watches an AWS account for threats and reports them as findings. These resources turn on its custom detection rules and export the findings to S3. Notation doesn't manage the detector, which turns GuardDuty on in a region. Create it outside Notation first.

> **These resources are Untested.** They only follow AWS's documentation. Try them in an account without production workloads first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`GuardDutyCustomDetectionRuleAssociation`](#rule-in-an-account) | A detection rule in your account | **Untested** |
| [`GuardDutyCustomDetectionRuleOrgConfiguration`](#rule-in-an-organization) | A detection rule in the accounts of an organization | **Untested** |
| [`GuardDutyPublishingDestination`](#export-to-s3) | The export of findings to S3 | **Untested** |

GuardDuty is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-guardduty")
```

Import the classes from `@notation/aws/resources/guardduty`.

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

| `Mode` | What a match does |
| :--- | :--- |
| `"DRY_RUN"` | Counts in a CloudWatch metric. **AWS ends a dry run after 14 days**, and the next deploy then starts another one |
| `"LIVE"` | Creates a finding. It doesn't end |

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

## AWS permissions

The identity that deploys needs these actions of `guardduty`:

| Used for | Actions |
| :--- | :--- |
| Rule in an account | `CreateCustomDetectionRuleAssociation`, `GetCustomDetectionRuleAssociation`, `UpdateCustomDetectionRuleAssociation`, `DeleteCustomDetectionRuleAssociation`, `TagResource`, `UntagResource` |
| Rule in an organization | `CreateCustomDetectionRuleOrgConfiguration`, `GetCustomDetectionRuleOrgConfiguration`, `UpdateCustomDetectionRuleOrgConfiguration`, `DeleteCustomDetectionRuleOrgConfiguration` |
| Export to S3 | `CreatePublishingDestination`, `DescribePublishingDestination`, `UpdatePublishingDestination`, `DeletePublishingDestination` |
