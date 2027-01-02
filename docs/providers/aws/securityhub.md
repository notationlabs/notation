# AWS Security Hub

AWS Security Hub collects security findings from AWS services and other products. Notation manages which Regions send their findings to your home Region, and how findings are grouped, changed and sent on.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                     | Manages                                                    | Status       |
| :-------------------------------------------------------- | :--------------------------------------------------------- | :----------- |
| [`SecurityHubAggregatorV2`](#aggregators)                 | The linked Regions of Security Hub                         | **Untested** |
| [`SecurityHubFindingAggregator`](#aggregators)            | The linked Regions of Security Hub CSPM                    | **Untested** |
| [`SecurityHubAutomationRuleV2`](#automation-rule)         | A rule that changes findings, or opens tickets for them    | **Untested** |
| [`SecurityHubConnectorV2`](#jira-connector)               | A connection to Jira Cloud                                 | **Untested** |
| [`SecurityHubInsight`](#insight)                          | A saved filter of findings                                 | **Untested** |
| [`SecurityHubActionTarget`](#custom-action)               | A button that sends findings to EventBridge                | **Untested** |
| [`SecurityHubConfigurationPolicy`](#configuration-policy) | Standards and controls for the accounts of an organization | **Untested** |

Security Hub is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-securityhub")
```

Import the classes from the path of the service, `@notation/aws/resources/securityhub`.

Notation doesn't turn on Security Hub. Turn it on in the home Region and in each linked Region first.

## Aggregators

Security Hub and Security Hub CSPM (Cloud Security Posture Management) each have an aggregator of their own. Deploy creates it in the Region that it runs in, which becomes the home Region:

```ts [infra/security.ts]
import {
  SecurityHubAggregatorV2,
  SecurityHubFindingAggregator,
} from "@notation/aws/resources/securityhub";

export const hub = new SecurityHubAggregatorV2("hub", {
  config: {
    RegionLinkingMode: "SPECIFIED_REGIONS",
    LinkedRegions: ["eu-central-1", "us-east-1"],
  },
});

export const cspm = new SecurityHubFindingAggregator("cspm", {
  config: {
    RegionLinkingMode: "SPECIFIED_REGIONS",
    Regions: ["eu-central-1", "us-east-1"],
  },
});
```

**The setting applies to the whole account**, so declare it in one app and one stage. Choose a home Region that AWS enables by default. To link a Region that you have to opt in to, enable it in the account first.

Change or destroy an aggregator from its home Region. Destroying it stops the collection of findings from the linked Regions.

## Automation rule

A rule changes each finding that matches its criteria. This one lowers the severity in a sandbox account:

```ts [infra/security.ts]
import { SecurityHubAutomationRuleV2 } from "@notation/aws/resources/securityhub";

export const rule = new SecurityHubAutomationRuleV2("sandbox", {
  config: {
    RuleName: "sandbox",
    Description: "Lowers the severity of findings in the sandbox account",
    RuleOrder: 1,
    RuleStatus: "ENABLED",
    Criteria: {
      OcsfFindingCriteria: {
        CompositeFilters: [
          {
            StringFilters: [
              {
                FieldName: "cloud.account.uid",
                Filter: { Value: "123456789012", Comparison: "EQUALS" },
              },
            ],
          },
        ],
      },
    },
    Actions: [
      { Type: "FINDING_FIELDS_UPDATE", FindingFieldsUpdate: { SeverityId: 2 } },
    ],
  },
});
```

An action can also open a ticket through a [connector](#jira-connector), or set how critical a resource is. Once set, `RuleStatus` can't be removed. Set it to `"DISABLED"` to pause the rule. An account can have 100 rules in each Region.

## Jira connector

```ts [infra/security.ts]
import { SecurityHubConnectorV2 } from "@notation/aws/resources/securityhub";

export const jira = new SecurityHubConnectorV2("jira", {
  config: { Name: "jira", Provider: { JiraCloud: { ProjectKey: "SEC" } } },
});
```

**Somebody has to sign in to Jira before the connector works.** Deploy creates the connector and finishes. Then run `aws securityhub get-connector-v2` with the output `ConnectorId`, and open the `AuthUrl` in the answer.

The resource supports only Jira Cloud. AWS can't change all settings of a connector for ServiceNow, Azure or Google Cloud, so set those up outside Notation. Deploy can't see whether the project in AWS differs from your code. `Name` and `KmsKeyArn` can't change.

## Insight

An insight is a filter of findings that Security Hub CSPM groups by one attribute:

```ts [infra/security.ts]
import { SecurityHubInsight } from "@notation/aws/resources/securityhub";

export const criticals = new SecurityHubInsight("criticals", {
  config: {
    Name: "Critical findings by account",
    Filters: {
      SeverityLabel: [{ Value: "CRITICAL", Comparison: "EQUALS" }],
      RecordState: [{ Value: "ACTIVE", Comparison: "EQUALS" }],
    },
    GroupByAttribute: "AwsAccountId",
  },
});
```

An account can have 100 insights in each Region. Destroying one doesn't change the findings.

## Custom action

A custom action appears in the menu of a finding in the Security Hub CSPM console, and sends the selected findings to EventBridge:

```ts [infra/security.ts]
import { SecurityHubActionTarget } from "@notation/aws/resources/securityhub";

export const action = new SecurityHubActionTarget("ticket", {
  config: {
    Id: "OpenTicket",
    Name: "Open a ticket",
    Description: "Sends the finding to the ticket system",
  },
});
```

Write an EventBridge rule for the output `ActionTargetArn` to handle them. `Id` can't change.

## Configuration policy

In an AWS organization, a policy turns on Security Hub CSPM, its standards and its controls. Deploy it in the home Region of the account that is the delegated administrator:

```ts [infra/security.ts]
import { SecurityHubConfigurationPolicy } from "@notation/aws/resources/securityhub";

export const policy = new SecurityHubConfigurationPolicy("baseline", {
  config: {
    Name: "baseline",
    ConfigurationPolicy: {
      SecurityHub: {
        ServiceEnabled: true,
        EnabledStandardIdentifiers: [
          "arn:aws:securityhub:eu-west-1::standards/aws-foundational-security-best-practices/v/1.0.0",
        ],
        SecurityControlsConfiguration: {
          DisabledSecurityControlIdentifiers: ["CloudTrail.2"],
        },
      },
    },
  },
});
```

**The policy does nothing until you associate it** with accounts or organizational units, which you do outside Notation. After that, each change applies to all of them. A list in `DisabledSecurityControlIdentifiers` turns on every other control, also new ones. A list in `EnabledSecurityControlIdentifiers` turns off every other control.

Once set, `Description` can't be removed. Remove the associations before you destroy the policy.

## Reference

A **fixed** parameter can't change after the resource is created. Deploy refuses the change, and doesn't see one that was made outside your code.

### `SecurityHubAggregatorV2`

| Parameter           | Description                                                   |
| :------------------ | :------------------------------------------------------------ |
| `RegionLinkingMode` | Required. AWS documents `"SPECIFIED_REGIONS"`                 |
| `LinkedRegions`     | The Regions that send findings. Once set, it can't be removed |
| `Tags`              | The tags, as an object with a value for each key              |

The outputs are `AggregatorV2Arn` and `AggregationRegion`, the home Region. Deploy needs the permissions `CreateAggregatorV2`, `GetAggregatorV2`, `UpdateAggregatorV2`, `DeleteAggregatorV2`, `ListTagsForResource`, `TagResource` and `UntagResource` of `securityhub`.

### `SecurityHubFindingAggregator`

| Parameter           | Description                                                                                                                                         |
| :------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RegionLinkingMode` | Required. `"ALL_REGIONS"`, `"ALL_REGIONS_EXCEPT_SPECIFIED"`, `"SPECIFIED_REGIONS"` or `"NO_REGIONS"`                                                |
| `Regions`           | The Regions to link, or to leave out with `"ALL_REGIONS_EXCEPT_SPECIFIED"`. Once set, it can't be removed. Set it to `[]` for a mode without a list |

The outputs are `FindingAggregatorArn` and `FindingAggregationRegion`, the home Region. Deploy needs the permissions `CreateFindingAggregator`, `GetFindingAggregator`, `UpdateFindingAggregator` and `DeleteFindingAggregator` of `securityhub`.

### Permissions of the other resources

Deploy needs these permissions of `securityhub`. Automation rules, connectors and configuration policies also need `ListTagsForResource`, `TagResource` and `UntagResource`.

| Resource             | Permissions                                                                                                        |
| :------------------- | :----------------------------------------------------------------------------------------------------------------- |
| Automation rule      | `CreateAutomationRuleV2`, `GetAutomationRuleV2`, `UpdateAutomationRuleV2` and `DeleteAutomationRuleV2`             |
| Jira connector       | `CreateConnectorV2`, `GetConnectorV2`, `UpdateConnectorV2` and `DeleteConnectorV2`                                 |
| Insight              | `CreateInsight`, `GetInsights`, `UpdateInsight` and `DeleteInsight`                                                |
| Custom action        | `CreateActionTarget`, `DescribeActionTargets`, `UpdateActionTarget` and `DeleteActionTarget`                       |
| Configuration policy | `CreateConfigurationPolicy`, `GetConfigurationPolicy`, `UpdateConfigurationPolicy` and `DeleteConfigurationPolicy` |
