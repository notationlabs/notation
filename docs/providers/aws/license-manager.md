# AWS License Manager

AWS License Manager tracks which software licenses you use and where. These resources find your licensed software, group it, and report on it.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                | Manages                                | Status       |
| :--------------------------------------------------- | :------------------------------------- | :----------- |
| [`LicenseManagerAssetRuleset`](#asset-ruleset)       | Rules that find licenses and instances | **Untested** |
| [`LicenseManagerAssetGroup`](#asset-group)           | What the rules find, tracked together  | **Untested** |
| [`LicenseManagerReportGenerator`](#report-generator) | Regular usage reports                  | **Untested** |

There are no resources for license configurations, licenses and their tokens. Create them with another tool.

License Manager is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-license-manager")
```

Import the classes from the path of the service, `@notation/aws/resources/license-manager`. AWS assigns the ARNs. `Tags` is an object, such as `{ team: "it" }`. Deploy removes a tag that isn't in your code. Deploy refuses to remove a `Description` once it is set.

## Asset ruleset

Each rule compares a property of a license or an instance with a list of values:

```ts [infra/licenses.ts]
import { LicenseManagerAssetRuleset } from "@notation/aws/resources/license-manager";

export const windows = new LicenseManagerAssetRuleset("licenses:windows", {
  config: {
    Name: "windows",
    Rules: [
      {
        RuleStatement: {
          InstanceRuleStatement: {
            MatchingRuleStatement: {
              KeyToMatch: "Platform",
              Constraint: "EQUALS",
              ValueToMatch: ["Windows"],
            },
          },
        },
      },
    ],
  },
});
```

The keys depend on the kind of asset, so look them up in the License Manager user guide. Everything can change, and a change applies to every group that uses the ruleset. AWS refuses to delete a ruleset that a group still uses.

## Asset group

```ts [infra/licenses.ts]
import { LicenseManagerAssetGroup } from "@notation/aws/resources/license-manager";

export const servers = new LicenseManagerAssetGroup("licenses:servers", {
  config: {
    Name: "windows-servers",
    LicenseAssetGroupConfigurations: [{ UsageDimension: "vCPU" }],
    AssociatedLicenseAssetRulesetARNs: [
      windows.outputRef("LicenseAssetRulesetArn"),
    ],
  },
});
```

Everything can change, but deploy refuses to remove `Properties` once it is set. New assets can take 24 hours to show up. To find assets in other regions or accounts, turn that on in License Manager first.

The resource doesn't manage `Status`. AWS doesn't say whether an update keeps it, so if you disabled a group outside Notation, check it after a deploy that changes the group.

**Destroy deletes the group for good**, with the usage that it has tracked. The rulesets stay.

## Report generator

```ts [infra/licenses.ts]
import { LicenseManagerReportGenerator } from "@notation/aws/resources/license-manager";

export const monthly = new LicenseManagerReportGenerator("licenses:monthly", {
  config: {
    ReportGeneratorName: "monthly-usage",
    Type: ["LicenseAssetGroupUsageReport"],
    ReportContext: {
      licenseAssetGroupArns: [servers.outputRef("LicenseAssetGroupArn")],
    },
    ReportFrequency: { period: "MONTH", value: 1 },
  },
});
```

AWS only accepts `1` as the `value`. `reportStartDate` and `reportEndDate` are a `Date`. Everything can change, up to 25 times a day.

License Manager puts the reports in an S3 bucket of its own choice. Destroy stops new reports and keeps the old ones.

## Permissions

| Resource         | Permissions of `license-manager`                                                                                                                        |
| :--------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Asset ruleset    | `CreateLicenseAssetRuleset`, `GetLicenseAssetRuleset`, `UpdateLicenseAssetRuleset`, `DeleteLicenseAssetRuleset`                                         |
| Asset group      | `CreateLicenseAssetGroup`, `GetLicenseAssetGroup`, `UpdateLicenseAssetGroup`, `DeleteLicenseAssetGroup`                                                 |
| Report generator | `CreateLicenseManagerReportGenerator`, `GetLicenseManagerReportGenerator`, `UpdateLicenseManagerReportGenerator`, `DeleteLicenseManagerReportGenerator` |
| Every resource   | `ListTagsForResource`, `TagResource`, `UntagResource`                                                                                                   |
