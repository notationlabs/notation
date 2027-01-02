# Amazon Inspector

Amazon Inspector looks for security problems in servers, containers and source code.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                                                          | Manages                                        | Status       |
| :----------------------------------------------------------------------------- | :--------------------------------------------- | :----------- |
| [`Inspector2CodeSecurityScanConfiguration`](#code-security-scan-configuration) | When and how Inspector scans your repositories | **Untested** |

Amazon Inspector is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-inspector2")
```

Import the class from the path of the service, `@notation/aws/resources/inspector2`.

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

## Permissions

Deploy needs `CreateCodeSecurityScanConfiguration`, `GetCodeSecurityScanConfiguration`, `UpdateCodeSecurityScanConfiguration`, `DeleteCodeSecurityScanConfiguration`, `ListTagsForResource`, `TagResource` and `UntagResource` of `inspector2`.
