# Amazon Connect

Amazon Connect is a contact centre in the cloud. These resources manage parts of an existing instance: saved versions of its flows, notifications, routing attributes and the pages of its workspaces.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                          | Manages                                  | Status       |
| :------------------------------------------------------------- | :--------------------------------------- | :----------- |
| [`ConnectContactFlowVersion`](#flow-and-module-versions)       | A saved version of a flow                | **Untested** |
| [`ConnectContactFlowModuleVersion`](#flow-and-module-versions) | A saved version of a flow module         | **Untested** |
| [`ConnectNotification`](#notification)                         | A message to the users of the instance   | **Untested** |
| [`ConnectPredefinedAttribute`](#predefined-attribute)          | An attribute for routing, and its values | **Untested** |
| [`ConnectUseCase`](#use-case)                                  | What an integration is used for          | **Untested** |
| [`ConnectWorkspacePage`](#workspace-page)                      | The view that a workspace page shows     | **Untested** |

Amazon Connect is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-connect")
```

Import the classes from the path of the service, `@notation/aws/resources/connect`.

Notation has no resource for the instance, its flows, integrations, workspaces or views. Create them outside Notation and pass their IDs. It also has none for security profiles, evaluation forms and test cases.

`InstanceId` is fixed on every resource. To change a fixed parameter, declare another resource with a new ID, then remove the old one. Deploy doesn't compare fixed parameters with AWS, so it can't see a difference in them.

## Flow and module versions

A version keeps the content of a flow as it is when you deploy:

```ts [infra/flows.ts]
import {
  ConnectContactFlowModuleVersion,
  ConnectContactFlowVersion,
} from "@notation/aws/resources/connect";

const InstanceId = "01234567-89ab-cdef-0123-456789abcdef";

export const welcome = new ConnectContactFlowVersion("welcome-1", {
  config: {
    InstanceId,
    ContactFlowId: "11111111-2222-3333-4444-555555555555",
    Description: "Before the summer hours",
  },
});

export const login = new ConnectContactFlowModuleVersion("login-1", {
  config: {
    InstanceId,
    ContactFlowModuleId: "66666666-7777-8888-9999-000000000000",
  },
});
```

`Version` is the number that AWS gives it. A later change of the flow doesn't make a new version. Declare another resource for that, such as `welcome-2`.

To be sure of what you save, set `FlowContentSha256` or `FlowModuleContentSha256` to the checksum of the content. AWS refuses to save a version of a flow with another checksum. Every parameter is fixed.

**Destroying the resource deletes the saved version.** Keep an old version in your code for as long as you might go back to it.

## Notification

```ts [infra/notices.ts]
import { ConnectNotification } from "@notation/aws/resources/connect";

export const maintenance = new ConnectNotification("maintenance", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Recipients: [
      "arn:aws:connect:eu-west-1:111122223333:instance/01234567-89ab-cdef-0123-456789abcdef",
    ],
    Content: { en_US: "Maintenance tonight from 22:00" },
    Priority: "HIGH",
    ExpiresAt: new Date("2027-03-01T00:00:00Z"),
  },
});
```

`Recipients` takes the ARN of the instance for everyone, or the ARNs of up to 200 users. Deploy changes `Content` and `Tags` in place, and every recipient sees the new content. The other parameters are fixed.

Remove an expired notification from your code. AWS doesn't say whether it still returns one, and deploy creates a missing notification again.

## Predefined attribute

```ts [infra/routing.ts]
import { ConnectPredefinedAttribute } from "@notation/aws/resources/connect";

export const language = new ConnectPredefinedAttribute("language", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Name: "Language",
    Values: { StringList: ["English", "French"] },
    Purposes: [],
    AttributeConfiguration: { EnableValueValidationOnAssociation: true },
  },
});
```

`Name` is fixed, and deploy fails if it already exists. Deploy changes the other parameters in place. They are all required, because AWS doesn't say what an update does when it leaves one out. AWS refuses to delete an attribute that is in use.

## Use case

```ts [infra/integrations.ts]
import { ConnectUseCase } from "@notation/aws/resources/connect";

export const rules = new ConnectUseCase("rules", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    IntegrationAssociationId: "11111111-2222-3333-4444-555555555555",
    UseCaseType: "RULES_EVALUATION",
  },
});
```

`UseCaseType` is `"RULES_EVALUATION"` or `"CONNECT_CAMPAIGNS"`. Every parameter except `Tags` is fixed.

## Workspace page

This shows your own view on a page of a workspace:

```ts [infra/workspace.ts]
import { ConnectWorkspacePage } from "@notation/aws/resources/connect";

export const home = new ConnectWorkspacePage("home", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    WorkspaceId: "11111111-2222-3333-4444-555555555555",
    Page: "HOME",
    ResourceArn:
      "arn:aws:connect:eu-west-1:111122223333:instance/01234567-89ab-cdef-0123-456789abcdef/view/shop-home",
  },
});
```

`WorkspaceId` and `Page` are fixed, and deploy fails if the page already has a view. Deploy changes `ResourceArn`, `Slug` and `InputData` in place. When you remove `Slug` or `InputData`, deploy sends an empty text. `InputData` is JSON for the view. Don't put secrets in it, because the state stores it as plain text.

After a destroy, the page shows its default view again.

## Permissions

Deploy needs these actions of `connect` for the resources that you declare. Those with `Tags` also need `TagResource`, `UntagResource` and `ListTagsForResource`.

| Resource             | Actions                                                                                                              |
| :------------------- | :------------------------------------------------------------------------------------------------------------------- |
| Flow version         | `CreateContactFlowVersion`, `ListContactFlowVersions`, `DeleteContactFlowVersion`                                    |
| Module version       | `CreateContactFlowModuleVersion`, `ListContactFlowModuleVersions`, `DeleteContactFlowModuleVersion`                  |
| Notification         | `CreateNotification`, `DescribeNotification`, `UpdateNotificationContent`, `DeleteNotification`                      |
| Predefined attribute | `CreatePredefinedAttribute`, `DescribePredefinedAttribute`, `UpdatePredefinedAttribute`, `DeletePredefinedAttribute` |
| Use case             | `CreateUseCase`, `ListUseCases`, `DeleteUseCase`                                                                     |
| Workspace page       | `CreateWorkspacePage`, `ListWorkspacePages`, `UpdateWorkspacePage`, `DeleteWorkspacePage`                            |
