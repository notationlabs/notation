# AWS Security Hub

AWS Security Hub collects security findings from AWS services and other products. Security Hub CSPM (Cloud Security Posture Management) also checks your resources against security standards. Notation turns on Security Hub CSPM and its standards, and manages which Regions send their findings to your home Region, and how findings are grouped, changed and sent on.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                | Manages                                                    | Status       |
| :------------------------------------------------------------------- | :--------------------------------------------------------- | :----------- |
| [`SecurityHubHub`](#security-hub-cspm)                               | Whether Security Hub CSPM is on                            | **Untested** |
| [`SecurityHubStandard`](#standard)                                   | A security standard that checks your resources             | **Untested** |
| [`SecurityHubAggregatorV2`](#aggregators)                            | The linked Regions of Security Hub                         | **Untested** |
| [`SecurityHubFindingAggregator`](#aggregators)                       | The linked Regions of Security Hub CSPM                    | **Untested** |
| [`SecurityHubAutomationRuleV2`](#automation-rule)                    | A rule that changes findings, or opens tickets for them    | **Untested** |
| [`SecurityHubAutomationRule`](#automation-rule-of-security-hub-cspm) | A rule that changes findings of Security Hub CSPM          | **Untested** |
| [`SecurityHubConnectorV2`](#jira-connector)                          | A connection to Jira Cloud                                 | **Untested** |
| [`SecurityHubInsight`](#insight)                                     | A saved filter of findings                                 | **Untested** |
| [`SecurityHubActionTarget`](#custom-action)                          | A button that sends findings to EventBridge                | **Untested** |
| [`SecurityHubConfigurationPolicy`](#configuration-policy)            | Standards and controls for the accounts of an organization | **Untested** |
| [`SecurityHubConfigurationPolicyAssociation`](#policy-association)   | Which accounts get a configuration policy                  | **Untested** |

Security Hub is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-securityhub")
```

Import the classes from the path of the service, `@notation/aws/resources/securityhub`.

The classes whose names end in `V2` need Security Hub itself, which Notation doesn't turn on. Turn it on in the home Region and in each linked Region first. The other classes need only Security Hub CSPM, which `SecurityHubHub` turns on.

## Security Hub CSPM

`SecurityHubHub` is **Untested**, and deploy never replaces it. It turns on Security Hub CSPM for the account in the Region that deploy runs in:

```ts [infra/security.ts]
import { SecurityHubHub } from "@notation/aws/resources/securityhub";

export const cspmHub = new SecurityHubHub("cspm-hub", {
  config: {
    EnableDefaultStandards: false, // ← otherwise AWS also turns on its default standards
    AutoEnableControls: true,
    ControlFindingGenerator: "SECURITY_CONTROL",
    Tags: { team: "security" },
  },
});
```

**The setting applies to the whole account in the Region**, so declare it in one app and one stage. Deploy refuses to take over Security Hub CSPM if it is on already.

- `EnableDefaultStandards` only counts when deploy turns on Security Hub CSPM. Deploy refuses a later change. Set it to `false` if you want to declare each [standard](#standard).
- `AutoEnableControls` says whether new controls of your standards turn on by themselves.
- `ControlFindingGenerator` is `"SECURITY_CONTROL"` for one finding per check, or `"STANDARD_CONTROL"` for one finding per standard. A member account uses the value of its administrator account.
- What an update does to a setting that it leaves out is: Not known. Deploy therefore refuses to remove `AutoEnableControls` and `ControlFindingGenerator`, and sends back the live value of the one that your code doesn't have.

**Destroy turns off Security Hub CSPM for the account in the Region.** Its findings, insights, standards and settings are lost, also those that Notation didn't create.

## Standard

`SecurityHubStandard` is **Untested**, and deploy never replaces it. It turns on one security standard:

```ts [infra/security.ts]
import { SecurityHubStandard } from "@notation/aws/resources/securityhub";

export const cis = new SecurityHubStandard("cis", {
  config: {
    StandardsArn:
      "arn:aws:securityhub:eu-west-1::standards/cis-aws-foundations-benchmark/v/3.0.0",
  },
});
cis.dependOn(cspmHub); // ← AWS refuses a standard while Security Hub CSPM is off
```

`aws securityhub describe-standards` lists the ARNs. Most standards need a recorder of [AWS Config](./config-service.md#recorder-and-delivery-channel).

- Deploy waits until the standard is ready. If Security Hub CSPM reports it as incomplete or failed, deploy fails with the reason, and keeps the standard in its state. Fix the cause and deploy again.
- Deploy refuses a standard that is on already, such as a default standard of AWS. If someone else turns it on during the deploy, deploy takes it over.
- `StandardsArn` and `StandardsInput` can't change, and deploy can't see a change of `StandardsInput` that was made outside your code. Notation saves `StandardsInput` in its state as plain text, so **don't put a secret in it**.

**Destroy turns off the checks of the standard**, and the settings of its controls are lost.

## Aggregators

Security Hub and Security Hub CSPM each have an aggregator of their own. Deploy creates it in the Region that it runs in, which becomes the home Region:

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

`SecurityHubAutomationRuleV2` changes each finding of Security Hub that matches its criteria. For Security Hub CSPM, use [`SecurityHubAutomationRule`](#automation-rule-of-security-hub-cspm). This rule lowers the severity in a sandbox account:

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

## Automation rule of Security Hub CSPM

`SecurityHubAutomationRule` is **Untested**, and deploy never replaces it. This rule suppresses the findings of a sandbox account:

```ts [infra/security.ts]
import { SecurityHubAutomationRule } from "@notation/aws/resources/securityhub";

export const sandboxCspm = new SecurityHubAutomationRule("sandbox-cspm", {
  config: {
    RuleName: "sandbox",
    Description: "Suppresses findings in the sandbox account",
    RuleOrder: 1,
    Criteria: {
      AwsAccountId: [{ Value: "123456789012", Comparison: "EQUALS" }],
    },
    Actions: [
      {
        Type: "FINDING_FIELDS_UPDATE",
        FindingFieldsUpdate: { Workflow: { Status: "SUPPRESSED" } },
      },
    ],
  },
});
```

- Rules run from the lowest `RuleOrder` to the highest, and a later rule can overwrite the change of an earlier one. With `IsTerminal: true`, Security Hub CSPM stops after this rule.
- `RuleStatus: "DISABLED"` pauses the rule.
- What an update does to a setting that it leaves out is: Not known. Deploy therefore refuses to remove `RuleStatus` and `IsTerminal`, and sends back the live value of the one that your code doesn't have.
- What AWS does with a second rule of the same name is: Not known. Deploy refuses a name that another rule has, but can't see one that someone creates during the deploy.

An account can have 100 of these rules in each Region. Destroying a rule doesn't change back the findings that it changed.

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

**The policy does nothing until you associate it** with accounts or organizational units, as the [next section](#policy-association) shows. After that, each change applies to all of them. A list in `DisabledSecurityControlIdentifiers` turns on every other control, also new ones. A list in `EnabledSecurityControlIdentifiers` turns off every other control.

Once set, `Description` can't be removed. Remove the associations before you destroy the policy.

## Policy association

`SecurityHubConfigurationPolicyAssociation` is **Untested**, and deploy never replaces it. It applies a policy to an account, an organizational unit or the root of the organization:

```ts [infra/security.ts]
import { SecurityHubConfigurationPolicyAssociation } from "@notation/aws/resources/securityhub";

export const workloads = new SecurityHubConfigurationPolicyAssociation(
  "workloads",
  {
    config: {
      Target: { OrganizationalUnitId: "ou-ab12-cdefgh34" },
      ConfigurationPolicyIdentifier: policy.outputRef("Arn"),
    },
  },
);
```

**This changes the settings of every account in the target.** A policy with `ServiceEnabled: false` turns off Security Hub CSPM in all of them, and its findings are lost.

- `Target` has one of `AccountId`, `OrganizationalUnitId` and `RootId`, and can't change.
- `ConfigurationPolicyIdentifier` is the ID or the ARN of a policy, or `"SELF_MANAGED_SECURITY_HUB"` to let the accounts manage their own settings.
- Deploy waits until the policy is applied, and fails with the reason if it can't be applied to an account. The next deploy sends the policy again.
- Deploy refuses a target that has a policy of its own. A policy that the target inherits doesn't count. If someone else associates one during the deploy, deploy overwrites it.

After a destroy, the target inherits the policy of its parent, if that has one. Use `outputRef` as in the example, so that deploy removes the association before the policy.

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

Deploy needs these permissions of `securityhub`. The hub, automation rules, connectors and configuration policies also need `ListTagsForResource`, `TagResource` and `UntagResource`.

| Resource                             | Permissions                                                                                                                                    |
| :----------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------- |
| Automation rule                      | `CreateAutomationRuleV2`, `GetAutomationRuleV2`, `UpdateAutomationRuleV2` and `DeleteAutomationRuleV2`                                         |
| Jira connector                       | `CreateConnectorV2`, `GetConnectorV2`, `UpdateConnectorV2` and `DeleteConnectorV2`                                                             |
| Insight                              | `CreateInsight`, `GetInsights`, `UpdateInsight` and `DeleteInsight`                                                                            |
| Custom action                        | `CreateActionTarget`, `DescribeActionTargets`, `UpdateActionTarget` and `DeleteActionTarget`                                                   |
| Configuration policy                 | `CreateConfigurationPolicy`, `GetConfigurationPolicy`, `UpdateConfigurationPolicy` and `DeleteConfigurationPolicy`                             |
| Security Hub CSPM                    | `EnableSecurityHub`, `DescribeHub`, `UpdateSecurityHubConfiguration` and `DisableSecurityHub`. AWS can also need `iam:CreateServiceLinkedRole` |
| Standard                             | `BatchEnableStandards`, `GetEnabledStandards` and `BatchDisableStandards`                                                                      |
| Automation rule of Security Hub CSPM | `CreateAutomationRule`, `ListAutomationRules`, `BatchGetAutomationRules`, `BatchUpdateAutomationRules` and `BatchDeleteAutomationRules`        |
| Policy association                   | `StartConfigurationPolicyAssociation`, `GetConfigurationPolicyAssociation` and `StartConfigurationPolicyDisassociation`                        |
