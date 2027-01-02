---
"@notation/aws": minor
---

Add ten resources for four optional services. All are **Untested**, and none has a Blood version. They only follow AWS's documentation, and deploy refuses to replace them. Install the package of the service, such as `@notation/blueprints-aws-securityhub`, and import the classes from its path:

- `@notation/aws/resources/securityhub`: `SecurityHubHub`, `SecurityHubStandard`, `SecurityHubAutomationRule` and `SecurityHubConfigurationPolicyAssociation`
- `@notation/aws/resources/config-service`: `AWSConfigConfigurationAggregator` and `AWSConfigRemediationConfiguration`
- `@notation/aws/resources/inspector2`: `Inspector2Filter`
- `@notation/aws/resources/workspaces`: `WorkSpacesIpGroup`, `WorkSpacesWorkspaceDirectory` and `WorkSpacesWorkspace`

Destroying a `WorkSpacesWorkspace` deletes the files of its user, and destroying a `SecurityHubHub` turns off Security Hub CSPM for the account in the region.
