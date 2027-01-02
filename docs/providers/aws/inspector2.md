# Amazon Inspector

Amazon Inspector looks for security problems in servers, containers and source code.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                          | Manages                                        | Status       |
| :----------------------------------------------------------------------------- | :--------------------------------------------- | :----------- |
| [`Inspector2CodeSecurityScanConfiguration`](#code-security-scan-configuration) | When and how Inspector scans your repositories | **Untested** |
| [`Inspector2Filter`](#filter)                                                  | Which findings to hide, or a saved search      | **Untested** |

Amazon Inspector is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-inspector2")
```

Import the classes from the path of the service, `@notation/aws/resources/inspector2`.

## Code security scan configuration

Before you deploy this, connect Inspector to GitHub or GitLab in the AWS console. This configuration then scans every repository each Monday, and each pull request:

```ts [infra/security.ts]
import { Inspector2CodeSecurityScanConfiguration } from "@notation/aws/resources/inspector2";

export const codeScans = new Inspector2CodeSecurityScanConfiguration(
  "code-scans",
  {
    config: {
      CodeSecurityScanConfigurationName: "all-repositories",
      Level: "ACCOUNT",
      Configuration: {
        ruleSetCategories: ["SAST", "IAC", "SCA"],
        periodicScanConfiguration: {
          frequency: "WEEKLY",
          frequencyExpression: "cron(0 6 ? * MON *)",
        },
        continuousIntegrationScanConfiguration: {
          supportedEvents: ["PULL_REQUEST"],
        },
      },
      ScopeSettings: { projectSelectionScope: "ALL" },
    },
  },
);
```

`SAST` looks at your own code, `IAC` at infrastructure code, and `SCA` at the packages that you use.

- Only `Configuration` and `Tags` can change.
- With `Level: "ORGANIZATION"`, the configuration applies to all accounts of your organization, and can't have `Tags`.
- After a destroy, Inspector stops these scans.

## Filter

`Inspector2Filter` is **Untested**, and deploy never replaces it. This one hides the less severe findings of a sandbox account:

```ts [infra/security.ts]
import { Inspector2Filter } from "@notation/aws/resources/inspector2";

export const sandbox = new Inspector2Filter("sandbox", {
  config: {
    Name: "sandbox",
    Action: "SUPPRESS", // ← hides the findings. "NONE" only saves the filter
    FilterCriteria: {
      awsAccountId: [{ comparison: "EQUALS", value: "123456789012" }],
      severity: [
        { comparison: "EQUALS", value: "LOW" },
        { comparison: "EQUALS", value: "MEDIUM" },
      ],
    },
    Reason: "Nobody else can reach the sandbox",
  },
});
```

**A filter that is too wide hides real problems.** Look at the findings that match in the Inspector console before you set `"SUPPRESS"`. It can take 24 hours until the filter works.

- The optional parameters are `Description`, `Reason` and `Tags`.
- What an update does to a setting that it leaves out is: Not known. Deploy therefore refuses to remove `Description` and `Reason`, and sends back the live value of the one that your code doesn't have.
- What AWS does with a second filter of the same name is: Not known. Deploy goes through all filters and refuses a name that is taken. If someone else creates a filter with the name during the deploy, deploy might take it over.
- An account can have 500 filters in each region. In an organization, only the delegated administrator can hide findings.

After a destroy, or a change to `"NONE"`, Inspector shows the hidden findings again, and sends them to Security Hub CSPM and EventBridge.

## Permissions

Deploy needs these permissions of `inspector2`. Both resources also need `TagResource` and `UntagResource`.

| Resource                         | Permissions                                                                                                                                                                       |
| :------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code security scan configuration | `CreateCodeSecurityScanConfiguration`, `GetCodeSecurityScanConfiguration`, `UpdateCodeSecurityScanConfiguration`, `DeleteCodeSecurityScanConfiguration` and `ListTagsForResource` |
| Filter                           | `CreateFilter`, `ListFilters`, `UpdateFilter` and `DeleteFilter`                                                                                                                  |
