# Amazon Connect

Amazon Connect is a contact centre in the cloud. These resources manage parts of an existing instance: its flows and their saved versions, integrations, notifications, routing attributes and the look of its workspaces.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                            | Manages                                  | Status       |
| :--------------------------------------------------------------- | :--------------------------------------- | :----------- |
| [`ConnectContactFlow`](#flow-and-module)                         | The steps of a call, chat or task        | **Untested** |
| [`ConnectContactFlowModule`](#flow-and-module)                   | Steps that several flows share           | **Untested** |
| [`ConnectContactFlowVersion`](#flow-and-module-versions)         | A saved version of a flow                | **Untested** |
| [`ConnectContactFlowModuleVersion`](#flow-and-module-versions)   | A saved version of a flow module         | **Untested** |
| [`ConnectNotification`](#notification)                           | A message to the users of the instance   | **Untested** |
| [`ConnectPredefinedAttribute`](#predefined-attribute)            | An attribute for routing, and its values | **Untested** |
| [`ConnectIntegrationAssociation`](#integration-association)      | Another service that the instance uses   | **Untested** |
| [`ConnectUseCase`](#use-case)                                    | What an integration is used for          | **Untested** |
| [`ConnectLexBotAssociation`](#lex-bot-association)               | An Amazon Lex V1 bot that flows can use  | **Untested** |
| [`ConnectAnalyticsDataAssociation`](#analytics-data-association) | A dataset that another account can read  | **Untested** |
| [`ConnectWorkspacePage`](#workspace-page)                        | The view that a workspace page shows     | **Untested** |
| [`ConnectWorkspaceMedia`](#workspace-media)                      | A logo of a workspace                    | **Untested** |

Amazon Connect is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-connect")
```

Import the classes from the path of the service, `@notation/aws/resources/connect`.

Notation has no resource for the instance, its workspaces or views. Create them outside Notation and pass their IDs. It also has none for security profiles, evaluation forms and test cases.

`InstanceId` is fixed on every resource. To change a fixed parameter, declare another resource with a new ID, then remove the old one. Deploy doesn't compare fixed parameters with AWS, so it can't see a difference in them.

## Flow and module

The content of a flow is JSON in the [Flow language](https://docs.aws.amazon.com/connect/latest/APIReference/flow-language.html) of Connect. You can copy it from a flow that you exported:

```ts [infra/flows.ts]
import { readFileSync } from "node:fs";
import {
  ConnectContactFlow,
  ConnectContactFlowModule,
} from "@notation/aws/resources/connect";

const InstanceId = "01234567-89ab-cdef-0123-456789abcdef";

export const identify = new ConnectContactFlowModule("identify", {
  config: {
    InstanceId,
    Name: "Identify the customer",
    Content: readFileSync("flows/identify.json", "utf8"),
  },
});

export const inbound = new ConnectContactFlow("inbound", {
  config: {
    InstanceId,
    Name: "Inbound calls",
    Type: "CONTACT_FLOW",
    Content: readFileSync("flows/inbound.json", "utf8"),
  },
});
```

Deploy changes `Name`, `Description`, `Content` and `Tags` in place, and also the `Settings` of a module. It can't remove a `Description` or `Settings`, because AWS doesn't say whether it then keeps the old value. Names must be unique in the instance.

- **`Type` and `ExternalInvocationConfiguration` are fixed.**
- **Leave out `Status`.** With `"SAVED"`, AWS creates a flow that isn't published, and deploy can't read such a flow.
- **Deploy can't see unpublished edits** that someone makes in the Connect console after the flow is published.
- **Deploy doesn't archive flows**, and doesn't notice if someone else does.
- **Don't put secrets in the content.** Notation stores it in the state and shows it in plans.

**Destroying a flow or module can delete its saved versions.** AWS doesn't say what happens to them. Before you destroy one, remove it from the phone numbers and flows that use it.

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

## Integration association

An integration association connects the instance to another AWS service or an external application:

```ts [infra/integrations.ts]
import { ConnectIntegrationAssociation } from "@notation/aws/resources/connect";

export const app = new ConnectIntegrationAssociation("orders-app", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    IntegrationType: "APPLICATION",
    IntegrationArn:
      "arn:aws:app-integrations:eu-west-1:111122223333:application/11111111-2222-3333-4444-555555555555",
  },
});
```

Only `Tags` can change. `InstanceId` must be the ID of the instance, not its ARN. Deploy fails if the association already exists.

AWS refuses to delete an association that still has use cases, so remove them first. If a [use case](#use-case) in your code takes `app.outputRef("IntegrationAssociationId")`, deploy deletes the two in the right order.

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

## Lex bot association

This lets the flows of the instance use an Amazon Lex V1 bot:

```ts [infra/integrations.ts]
import { ConnectLexBotAssociation } from "@notation/aws/resources/connect";

export const orderBot = new ConnectLexBotAssociation("order-bot", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Name: "OrderStatus",
    LexRegion: "eu-west-1",
  },
});
```

Every parameter is fixed. It doesn't work for Lex V2 bots. After a destroy, flows that use the bot can't reach it. The bot stays.

Deploy refuses an association that already exists. If someone else creates the same one just before deploy does, deploy takes it over. The same applies to analytics data associations.

## Analytics data association

This shares a dataset of the instance with an account, which can then query it:

```ts [infra/analytics.ts]
import { ConnectAnalyticsDataAssociation } from "@notation/aws/resources/connect";

export const contacts = new ConnectAnalyticsDataAssociation("contacts", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    DataSetId: "contact_record",
    TargetAccountId: "444455556666",
  },
});
```

Every parameter is required and fixed. AWS shares the dataset through AWS Resource Access Manager. **The account loses its access when you destroy the association.** The data stays in the instance.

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

## Workspace media

```ts [infra/workspace.ts]
import { readFileSync } from "node:fs";
import { ConnectWorkspaceMedia } from "@notation/aws/resources/connect";

export const logo = new ConnectWorkspaceMedia("logo", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    WorkspaceId: "11111111-2222-3333-4444-555555555555",
    MediaType: "IMAGE_LOGO_LIGHT_HORIZONTAL",
    MediaSource: readFileSync("images/logo.txt", "utf8"),
  },
});
```

`MediaSource` holds the image as text of up to 533,333 characters. AWS's documentation doesn't say which format it expects.

**Every parameter is fixed.** To change a logo, remove the resource, deploy, and add it again with the new image. Deploy can't see whether someone replaced the image outside your code. It refuses a media type that the workspace already has, but overwrites one that someone else adds just before deploy does.

## Permissions

Deploy needs these actions of `connect` for the resources that you declare. Those with `Tags` also need `TagResource`, `UntagResource` and `ListTagsForResource`. An integration can need more permissions, which depend on its type.

| Resource                   | Actions                                                                                                                                                |
| :------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Flow                       | `CreateContactFlow`, `DescribeContactFlow`, `UpdateContactFlowContent`, `UpdateContactFlowMetadata`, `DeleteContactFlow`                               |
| Module                     | `CreateContactFlowModule`, `DescribeContactFlowModule`, `UpdateContactFlowModuleContent`, `UpdateContactFlowModuleMetadata`, `DeleteContactFlowModule` |
| Flow version               | `CreateContactFlowVersion`, `ListContactFlowVersions`, `DeleteContactFlowVersion`                                                                      |
| Module version             | `CreateContactFlowModuleVersion`, `ListContactFlowModuleVersions`, `DeleteContactFlowModuleVersion`                                                    |
| Notification               | `CreateNotification`, `DescribeNotification`, `UpdateNotificationContent`, `DeleteNotification`                                                        |
| Predefined attribute       | `CreatePredefinedAttribute`, `DescribePredefinedAttribute`, `UpdatePredefinedAttribute`, `DeletePredefinedAttribute`                                   |
| Integration association    | `CreateIntegrationAssociation`, `ListIntegrationAssociations`, `DeleteIntegrationAssociation`                                                          |
| Use case                   | `CreateUseCase`, `ListUseCases`, `DeleteUseCase`                                                                                                       |
| Lex bot association        | `AssociateLexBot`, `ListLexBots`, `DisassociateLexBot`                                                                                                 |
| Analytics data association | `AssociateAnalyticsDataSet`, `ListAnalyticsDataAssociations`, `DisassociateAnalyticsDataSet`                                                           |
| Workspace page             | `CreateWorkspacePage`, `ListWorkspacePages`, `UpdateWorkspacePage`, `DeleteWorkspacePage`                                                              |
| Workspace media            | `ImportWorkspaceMedia`, `ListWorkspaceMedia`, `DeleteWorkspaceMedia`                                                                                   |
