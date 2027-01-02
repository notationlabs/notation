# Amazon Connect

Amazon Connect is a contact centre in the cloud. These resources manage an instance and most of its parts, such as flows, users, phone numbers, rules, dashboards and workspaces.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                              | Manages                                   | Status       |
| :----------------------------------------------------------------- | :---------------------------------------- | :----------- |
| [`ConnectInstance`](#instance)                                     | A contact centre                          | **Untested** |
| [`ConnectApprovedOrigin`](#approved-origin)                        | A website that can embed the instance     | **Untested** |
| [`ConnectSecurityKey`](#security-key)                              | A public key that encrypts customer input | **Untested** |
| [`ConnectLambdaFunctionAssociation`](#lambda-function-association) | A Lambda function that flows can call     | **Untested** |
| [`ConnectPhoneNumber`](#phone-number)                              | A phone number of the instance            | **Untested** |
| [`ConnectEmailAddress`](#email-address)                            | An email address of the instance          | **Untested** |
| [`ConnectHoursOfOperationOverride`](#hours-of-operation-override)  | Other opening hours for some days         | **Untested** |
| [`ConnectUser`](#user)                                             | An agent or another user                  | **Untested** |
| [`ConnectUserHierarchyGroup`](#user-hierarchy-group)               | A group of users in the hierarchy         | **Untested** |
| [`ConnectQuickConnect`](#quick-connect)                            | A target for transfers                    | **Untested** |
| [`ConnectTaskTemplate`](#task-template)                            | The form of a new task                    | **Untested** |
| [`ConnectPrompt`](#prompt)                                         | An audio file that flows play             | **Untested** |
| [`ConnectVocabulary`](#vocabulary)                                 | Words for the transcription of calls      | **Untested** |
| [`ConnectDataTable`](#data-table)                                  | A table that flows can read               | **Untested** |
| [`ConnectRule`](#rule)                                             | Actions that run after an event           | **Untested** |
| [`ConnectExtractionDefinition`](#extraction-definition)            | Data that generative AI finds in contacts | **Untested** |
| [`ConnectMetric`](#metric)                                         | A custom metric                           | **Untested** |
| [`ConnectAnalyticsWidget`](#dashboard-and-widget)                  | A saved widget for dashboards             | **Untested** |
| [`ConnectAnalyticsDashboard`](#dashboard-and-widget)               | A dashboard                               | **Untested** |
| [`ConnectContactFlow`](#flow-and-module)                           | The steps of a call, chat or task         | **Untested** |
| [`ConnectContactFlowModule`](#flow-and-module)                     | Steps that several flows share            | **Untested** |
| [`ConnectContactFlowVersion`](#flow-and-module-versions)           | A saved version of a flow                 | **Untested** |
| [`ConnectContactFlowModuleVersion`](#flow-and-module-versions)     | A saved version of a flow module          | **Untested** |
| [`ConnectContactFlowAlias`](#flow-and-module-aliases)              | A name for a saved version of a flow      | **Untested** |
| [`ConnectContactFlowModuleAlias`](#flow-and-module-aliases)        | A name for a saved version of a module    | **Untested** |
| [`ConnectNotification`](#notification)                             | A message to the users of the instance    | **Untested** |
| [`ConnectPredefinedAttribute`](#predefined-attribute)              | An attribute for routing, and its values  | **Untested** |
| [`ConnectIntegrationAssociation`](#integration-association)        | Another service that the instance uses    | **Untested** |
| [`ConnectUseCase`](#use-case)                                      | What an integration is used for           | **Untested** |
| [`ConnectLexBotAssociation`](#lex-bot-association)                 | An Amazon Lex V1 bot that flows can use   | **Untested** |
| [`ConnectAnalyticsDataAssociation`](#analytics-data-association)   | A dataset that another account can read   | **Untested** |
| [`ConnectView`](#view)                                             | A screen for agents                       | **Untested** |
| [`ConnectWorkspace`](#workspace)                                   | A workspace for users                     | **Untested** |
| [`ConnectWorkspacePage`](#workspace-page)                          | The view that a workspace page shows      | **Untested** |
| [`ConnectWorkspaceMedia`](#workspace-media)                        | A logo of a workspace                     | **Untested** |

Amazon Connect is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-connect")
```

Import the classes from the path of the service, `@notation/aws/resources/connect`.

Notation has no resource for the storage of recordings and transcripts, security profiles, routing profiles, queues, hours of operation, evaluation forms and test cases. Create them outside Notation and pass their IDs.

## What the resources have in common

- **`InstanceId` is fixed**, except on a phone number. To change a fixed parameter, declare another resource with a new ID, then remove the old one.
- **Deploy doesn't compare fixed parameters** with AWS, so it can't see a difference in them.
- **Deploy can't remove most optional parameters** once they are set, such as `Description`, because AWS doesn't say whether it then keeps the old value. Set another value instead.
- **AWS can add defaults inside an object**, such as `PhoneConfig`. If each deploy finds a change there, set the members that the plan shows.
- **Don't put secrets in free text**, such as the content of a flow, a rule or a template. Notation stores it in the state and shows it in plans. Only the `Password` of a user is protected.
- **Names must be unique** in the instance for most resources. Deploy then refuses a name that exists.

## Instance

```ts [infra/instance.ts]
import { ConnectInstance } from "@notation/aws/resources/connect";

export const support = new ConnectInstance("support", {
  config: {
    IdentityManagementType: "CONNECT_MANAGED",
    InstanceAlias: "shop-support",
    InboundCallsEnabled: true,
    OutboundCallsEnabled: false,
  },
});
```

Other resources take `support.outputRef("Id")` as their `InstanceId`. `Arn` and `InstanceAccessUrl` are outputs too. `InstanceAlias` is needed with `CONNECT_MANAGED` and `SAML`, and `DirectoryId` with `EXISTING_DIRECTORY`.

Only `Tags` can change. Deploy refuses to change `InboundCallsEnabled` and `OutboundCallsEnabled`, so change them in the Connect console. Deploy can't make a replica of an instance in another Region.

**Destroying the instance deletes the whole contact centre**, with its users, flows, phone numbers and settings. AWS also limits how many instances you can create and delete in 30 days. After that, you wait 30 days.

## Approved origin

This lets a website embed the Contact Control Panel of the instance:

```ts [infra/instance.ts]
import { ConnectApprovedOrigin } from "@notation/aws/resources/connect";

export const crm = new ConnectApprovedOrigin("crm", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Origin: "https://crm.example.com",
  },
});
```

`Origin` must be in lowercase, without a path or a slash at the end. Both parameters are fixed. The website loses its access when you destroy the resource.

Deploy refuses an origin that is already allowed. If someone else adds the same one just before deploy does, deploy takes it over. The same applies to Lambda function associations.

## Security key

```ts [infra/instance.ts]
import { readFileSync } from "node:fs";
import { ConnectSecurityKey } from "@notation/aws/resources/connect";

export const inputKey = new ConnectSecurityKey("input-key", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Key: readFileSync("keys/connect-public.pem", "utf8"),
  },
});
```

Connect uses the key to [encrypt what customers enter](https://docs.aws.amazon.com/connect/latest/adminguide/encrypt-data.html). **`Key` is the public key.** Never use the private key here, because Notation stores the value as plain text in the state.

Both parameters are fixed. An instance can have two keys. To change the key, add the new one, update your flows, and then remove the old one.

## Lambda function association

This lets the flows of the instance call a Lambda function:

```ts [infra/instance.ts]
import { ConnectLambdaFunctionAssociation } from "@notation/aws/resources/connect";

export const lookup = new ConnectLambdaFunctionAssociation("lookup", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    FunctionArn: "arn:aws:lambda:eu-west-1:111122223333:function:lookup",
  },
});
```

Both parameters are fixed. Use the full ARN of the function, not its name. After a destroy, flows that call the function fail. The function stays.

## Phone number

```ts [infra/numbers.ts]
import { ConnectPhoneNumber } from "@notation/aws/resources/connect";

export const sales = new ConnectPhoneNumber("sales", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    PhoneNumber: "+441632960000",
    PhoneNumberDescription: "Sales",
  },
});
```

First find an available number with [`SearchAvailablePhoneNumbers`](https://docs.aws.amazon.com/connect/latest/APIReference/API_SearchAvailablePhoneNumbers.html) or in the Connect console. AWS charges for a number from the moment that you claim it.

Deploy changes `InstanceId`, `PhoneNumberDescription` and `Tags` in place. Leave out `TargetArn`. Deploy can't connect the number to a flow, so do that in the Connect console, and check it after you move the number to another instance. Deploy also can't import a number from AWS End User Messaging.

**Destroying the resource releases the number.** Nobody can claim it again for up to 180 days, and you might not get it back. AWS also stops you from claiming more numbers if you release too many in 180 days.

## Email address

```ts [infra/numbers.ts]
import { ConnectEmailAddress } from "@notation/aws/resources/connect";

export const help = new ConnectEmailAddress("help", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    EmailAddress: "help@support.example.com",
    DisplayName: "Shop support",
  },
});
```

Deploy changes `DisplayName`, `Description` and `Tags` in place. It doesn't manage the alias that forwards mail to another address. The instance stops receiving mail at the address after a destroy.

## Hours of operation override

This changes the opening hours on some days, such as a holiday:

```ts [infra/hours.ts]
import { ConnectHoursOfOperationOverride } from "@notation/aws/resources/connect";

export const christmas = new ConnectHoursOfOperationOverride("christmas", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    HoursOfOperationId: "11111111-2222-3333-4444-555555555555",
    Name: "Christmas Eve",
    EffectiveFrom: "2027-12-24",
    EffectiveTill: "2027-12-24",
    Config: [
      {
        Day: "FRIDAY",
        StartTime: { Hours: 9, Minutes: 0 },
        EndTime: { Hours: 12, Minutes: 0 },
      },
    ],
  },
});
```

`HoursOfOperationId` is fixed. Deploy changes the other parameters in place. The usual hours apply again after a destroy.

## User

```ts [infra/users.ts]
import { ConnectUser } from "@notation/aws/resources/connect";

export const ada = new ConnectUser("ada", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Username: "ada",
    IdentityInfo: {
      FirstName: "Ada",
      LastName: "Lovelace",
      Email: "ada@example.com",
    },
    PhoneConfig: {
      PhoneType: "SOFT_PHONE",
      AutoAccept: false,
      AfterContactWorkTimeLimit: 0,
    },
    SecurityProfileIds: ["11111111-2222-3333-4444-555555555555"],
    RoutingProfileId: "66666666-7777-8888-9999-000000000000",
  },
});
```

- **`Username`, `Password` and `DirectoryUserId` are fixed.** An instance with `CONNECT_MANAGED` needs a `Password` for each new user. The others refuse it. Notation treats it as a secret, and can't change it later.
- **Use `PhoneConfig` or the settings for each channel**, such as `AutoAcceptConfigs`. AWS refuses the same setting in both.
- **Remove the quick connects of a user** after you destroy the user. AWS leaves them in place.

Destroying a user deletes the account with its password.

## User hierarchy group

```ts [infra/users.ts]
import { ConnectUserHierarchyGroup } from "@notation/aws/resources/connect";

export const london = new ConnectUserHierarchyGroup("london", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Name: "London",
  },
});
```

Deploy changes `Name` and `Tags` in place. `ParentGroupId` is fixed. AWS refuses to delete a group that has users or child groups, so move them first.

## Quick connect

```ts [infra/users.ts]
import { ConnectQuickConnect } from "@notation/aws/resources/connect";

export const bank = new ConnectQuickConnect("bank", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Name: "Bank",
    QuickConnectConfig: {
      QuickConnectType: "PHONE_NUMBER",
      PhoneConfig: { PhoneNumber: "+441632960001" },
    },
  },
});
```

Set the object that belongs to the type: `UserConfig`, `QueueConfig`, `PhoneConfig` or `FlowConfig`. Deploy changes everything except `InstanceId` in place. Agents can't use the quick connect after a destroy.

## Task template

```ts [infra/tasks.ts]
import { ConnectTaskTemplate } from "@notation/aws/resources/connect";

export const refund = new ConnectTaskTemplate("refund", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Name: "Refund",
    Fields: [
      { Id: { Name: "Name" }, Type: "NAME" },
      { Id: { Name: "Order" }, Type: "TEXT" },
    ],
    Constraints: { RequiredFields: [{ Id: { Name: "Order" } }] },
  },
});
```

Each update replaces the whole template, so deploy can also remove optional parameters. The template has no `Tags`, because AWS doesn't let you set them when you create one.

## Prompt

```ts [infra/prompts.ts]
import { ConnectPrompt } from "@notation/aws/resources/connect";

export const greeting = new ConnectPrompt("greeting", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Name: "Greeting",
    S3Uri: "s3://shop-audio/greeting.wav",
  },
});
```

Deploy changes `Name`, `Description`, `S3Uri` and `Tags` in place. AWS doesn't return `S3Uri`, so deploy can't see whether someone changed the audio. To use a new recording, upload it under another name and change `S3Uri`.

Flows that play the prompt can't find it after a destroy. Your file in S3 stays.

## Vocabulary

```ts [infra/prompts.ts]
import { readFileSync } from "node:fs";
import { ConnectVocabulary } from "@notation/aws/resources/connect";

export const products = new ConnectVocabulary("products", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    VocabularyName: "products-1",
    LanguageCode: "en-GB",
    Content: readFileSync("vocabulary/products.txt", "utf8"),
  },
});
```

`Content` is the table of words as text. Only `Tags` can change. For new words, declare another vocabulary with a new name. Deploy waits until AWS has processed the vocabulary, and again until it is deleted.

## Data table

```ts [infra/tables.ts]
import { ConnectDataTable } from "@notation/aws/resources/connect";

export const branches = new ConnectDataTable("branches", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Name: "Branches",
    TimeZone: "Europe/London",
    ValueLockLevel: "NONE",
    Status: "PUBLISHED",
  },
});
```

This makes an empty table. Add its attributes and values outside Notation. Deploy changes everything except `InstanceId` and `Status` in place.

**Destroying the table deletes its attributes, values, versions and audit history.**

## Rule

```ts [infra/rules.ts]
import { readFileSync } from "node:fs";
import { ConnectRule } from "@notation/aws/resources/connect";

export const complaints = new ConnectRule("complaints", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Name: "complaints",
    TriggerEventSource: { EventSourceName: "OnPostCallAnalysisAvailable" },
    Function: readFileSync("rules/complaints.json", "utf8"),
    Actions: [
      {
        ActionType: "GENERATE_EVENTBRIDGE_EVENT",
        EventBridgeAction: { Name: "complaint" },
      },
    ],
    PublishStatus: "PUBLISHED",
  },
});
```

`Function` holds the conditions in the [Rules Function language](https://docs.aws.amazon.com/connect/latest/APIReference/connect-rules-language.html). `TriggerEventSource` is fixed. Deploy changes the other parameters in place. The actions stop after a destroy.

## Extraction definition

```ts [infra/rules.ts]
import { ConnectExtractionDefinition } from "@notation/aws/resources/connect";

export const orderNumber = new ConnectExtractionDefinition("order-number", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Name: "Order number",
    ExtractionConfiguration: {
      PromptHint: "The number of the order that the customer asks about",
      NotFoundBehavior: { Behavior: "OMIT" },
    },
  },
});
```

Deploy changes everything except `InstanceId` in place. A rule uses the definition in an action of the type `EXTRACT_INFORMATION`.

## Metric

```ts [infra/analytics.ts]
import { ConnectMetric } from "@notation/aws/resources/connect";

export const answered = new ConnectMetric("answered", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Name: "Answered contacts",
    Unit: "INTEGER",
    MetricCalculation: {
      CalculationComponents: [{ Alias: "M1", MetricName: "CONTACTS_HANDLED" }],
      Calculation: "SUM(M1)",
    },
  },
});
```

`Status` is fixed, and deploy doesn't compare it with AWS. Deploy changes the other parameters in place. AWS refuses to delete a metric that a dashboard uses, so remove it from the dashboard first.

## Dashboard and widget

A dashboard shows saved widgets, widgets of its own, or both:

```ts [infra/analytics.ts]
import { readFileSync } from "node:fs";
import {
  ConnectAnalyticsDashboard,
  ConnectAnalyticsWidget,
} from "@notation/aws/resources/connect";

const InstanceId = "01234567-89ab-cdef-0123-456789abcdef";

export const handled = new ConnectAnalyticsWidget("handled", {
  config: {
    InstanceId,
    Name: "Handled contacts",
    Status: "PUBLISHED",
    Presentation: readFileSync("widgets/handled.json", "utf8"),
    MetricConfiguration: {
      Metrics: [{ MetricDefinition: { MetricId: "CONTACTS_HANDLED" } }],
    },
  },
});

export const overview = new ConnectAnalyticsDashboard("overview", {
  config: {
    InstanceId,
    Name: "Overview",
    Status: "PUBLISHED",
    Widgets: [{ Id: "11111111-2222-3333-4444-555555555555" }],
  },
});
```

`Presentation` is JSON that describes the chart. Deploy changes everything except `InstanceId` in place. Neither class has `Tags`, because AWS doesn't return the ARN that deploy needs to change them.

AWS refuses to delete a widget that is still on a dashboard. Remove it from the dashboard and deploy, then remove the widget.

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

## Flow and module aliases

An alias is a name for a saved version. Flows that use the alias get the new version when you change the alias:

```ts [infra/flows.ts]
import {
  ConnectContactFlowAlias,
  ConnectContactFlowModuleAlias,
} from "@notation/aws/resources/connect";

const InstanceId = "01234567-89ab-cdef-0123-456789abcdef";

export const live = new ConnectContactFlowAlias("live", {
  config: {
    InstanceId,
    ContactFlowId: "11111111-2222-3333-4444-555555555555",
    ContactFlowVersion: 3,
    Name: "live",
  },
});

export const liveLogin = new ConnectContactFlowModuleAlias("live-login", {
  config: {
    InstanceId,
    ContactFlowModuleId: "66666666-7777-8888-9999-000000000000",
    ContactFlowModuleVersion: 1,
    Name: "live",
  },
});
```

The flow or module is fixed. Deploy changes the version, `Name` and `Description` in place. It can't see whether someone else moved the alias to another version. A destroy deletes only the alias. The version stays.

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

## View

```ts [infra/workspace.ts]
import { readFileSync } from "node:fs";
import { ConnectView } from "@notation/aws/resources/connect";

export const shopHome = new ConnectView("shop-home", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Name: "shop-home",
    Status: "PUBLISHED",
    Content: {
      Template: readFileSync("views/home.json", "utf8"),
      Actions: ["Submit"],
    },
  },
});
```

**Always set `Status` to `"PUBLISHED"`.** Deploy reads only the published view. With `"SAVED"`, it can't find a new view, and a published one seems to change on each deploy.

Deploy changes everything except `InstanceId` in place. It can't see edits that someone saves without publishing them. **Destroying the view deletes its versions and aliases.** `ViewArn` is an output, which a [workspace page](#workspace-page) takes as its `ResourceArn`.

## Workspace

```ts [infra/workspace.ts]
import { ConnectWorkspace } from "@notation/aws/resources/connect";

export const shop = new ConnectWorkspace("shop", {
  config: {
    InstanceId: "01234567-89ab-cdef-0123-456789abcdef",
    Name: "shop",
    Title: "Shop support",
    Theme: {
      Light: { Palette: { Primary: { Default: "#0b6e4f" } } },
    },
  },
});
```

Deploy changes `Name`, `Title`, `Description`, `Theme` and `Tags` in place. It doesn't manage `Visibility`, because AWS sets it only after the workspace exists. Set who can see the workspace in the Connect console.

**Destroying the workspace deletes its pages, media and resource assignments.**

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

Deploy needs these actions of `connect` for the resources that you declare. Those with `Tags` also need `TagResource`, `UntagResource` and `ListTagsForResource`. Creating an instance, a number, a prompt or an integration can need permissions of other services too, which depend on what it uses.

| Resource                    | Actions                                                                                                                                                                                            |
| :-------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Flow                        | `CreateContactFlow`, `DescribeContactFlow`, `UpdateContactFlowContent`, `UpdateContactFlowMetadata`, `DeleteContactFlow`                                                                           |
| Module                      | `CreateContactFlowModule`, `DescribeContactFlowModule`, `UpdateContactFlowModuleContent`, `UpdateContactFlowModuleMetadata`, `DeleteContactFlowModule`                                             |
| Flow version                | `CreateContactFlowVersion`, `ListContactFlowVersions`, `DeleteContactFlowVersion`                                                                                                                  |
| Module version              | `CreateContactFlowModuleVersion`, `ListContactFlowModuleVersions`, `DeleteContactFlowModuleVersion`                                                                                                |
| Notification                | `CreateNotification`, `DescribeNotification`, `UpdateNotificationContent`, `DeleteNotification`                                                                                                    |
| Predefined attribute        | `CreatePredefinedAttribute`, `DescribePredefinedAttribute`, `UpdatePredefinedAttribute`, `DeletePredefinedAttribute`                                                                               |
| Integration association     | `CreateIntegrationAssociation`, `ListIntegrationAssociations`, `DeleteIntegrationAssociation`                                                                                                      |
| Use case                    | `CreateUseCase`, `ListUseCases`, `DeleteUseCase`                                                                                                                                                   |
| Lex bot association         | `AssociateLexBot`, `ListLexBots`, `DisassociateLexBot`                                                                                                                                             |
| Analytics data association  | `AssociateAnalyticsDataSet`, `ListAnalyticsDataAssociations`, `DisassociateAnalyticsDataSet`                                                                                                       |
| Workspace page              | `CreateWorkspacePage`, `ListWorkspacePages`, `UpdateWorkspacePage`, `DeleteWorkspacePage`                                                                                                          |
| Workspace media             | `ImportWorkspaceMedia`, `ListWorkspaceMedia`, `DeleteWorkspaceMedia`                                                                                                                               |
| Instance                    | `CreateInstance`, `DescribeInstance`, `DeleteInstance`                                                                                                                                             |
| Approved origin             | `AssociateApprovedOrigin`, `ListApprovedOrigins`, `DisassociateApprovedOrigin`                                                                                                                     |
| Security key                | `AssociateSecurityKey`, `ListSecurityKeys`, `DisassociateSecurityKey`                                                                                                                              |
| Lambda function association | `AssociateLambdaFunction`, `ListLambdaFunctions`, `DisassociateLambdaFunction`                                                                                                                     |
| Phone number                | `ClaimPhoneNumber`, `DescribePhoneNumber`, `UpdatePhoneNumber`, `UpdatePhoneNumberMetadata`, `ReleasePhoneNumber`                                                                                  |
| Email address               | `CreateEmailAddress`, `DescribeEmailAddress`, `UpdateEmailAddressMetadata`, `DeleteEmailAddress`                                                                                                   |
| Hours of operation override | `CreateHoursOfOperationOverride`, `DescribeHoursOfOperationOverride`, `UpdateHoursOfOperationOverride`, `DeleteHoursOfOperationOverride`                                                           |
| User                        | `CreateUser`, `DescribeUser`, `UpdateUserConfig`, `UpdateUserHierarchy`, `UpdateUserIdentityInfo`, `UpdateUserPhoneConfig`, `UpdateUserRoutingProfile`, `UpdateUserSecurityProfiles`, `DeleteUser` |
| User hierarchy group        | `CreateUserHierarchyGroup`, `DescribeUserHierarchyGroup`, `UpdateUserHierarchyGroupName`, `DeleteUserHierarchyGroup`                                                                               |
| Quick connect               | `CreateQuickConnect`, `DescribeQuickConnect`, `UpdateQuickConnectConfig`, `UpdateQuickConnectName`, `DeleteQuickConnect`                                                                           |
| Task template               | `CreateTaskTemplate`, `GetTaskTemplate`, `UpdateTaskTemplate`, `DeleteTaskTemplate`                                                                                                                |
| Prompt                      | `CreatePrompt`, `DescribePrompt`, `UpdatePrompt`, `DeletePrompt`                                                                                                                                   |
| Vocabulary                  | `CreateVocabulary`, `DescribeVocabulary`, `DeleteVocabulary`                                                                                                                                       |
| Data table                  | `CreateDataTable`, `DescribeDataTable`, `UpdateDataTableMetadata`, `DeleteDataTable`                                                                                                               |
| Rule                        | `CreateRule`, `DescribeRule`, `UpdateRule`, `DeleteRule`                                                                                                                                           |
| Extraction definition       | `CreateExtractionDefinition`, `DescribeExtractionDefinition`, `UpdateExtractionDefinition`, `DeleteExtractionDefinition`                                                                           |
| Metric                      | `CreateMetric`, `DescribeMetric`, `UpdateMetricContent`, `UpdateMetricMetadata`, `DeleteMetric`                                                                                                    |
| Widget                      | `CreateAnalyticsWidget`, `DescribeAnalyticsWidget`, `UpdateAnalyticsWidgetContent`, `UpdateAnalyticsWidgetMetadata`, `DeleteAnalyticsWidget`                                                       |
| Dashboard                   | `CreateAnalyticsDashboard`, `DescribeAnalyticsDashboard`, `UpdateAnalyticsDashboardContent`, `UpdateAnalyticsDashboardMetadata`, `DeleteAnalyticsDashboard`                                        |
| Flow alias                  | `CreateContactFlowAlias`, `DescribeContactFlowAlias`, `UpdateContactFlowAlias`, `DeleteContactFlowAlias`                                                                                           |
| Module alias                | `CreateContactFlowModuleAlias`, `DescribeContactFlowModuleAlias`, `UpdateContactFlowModuleAlias`, `DeleteContactFlowModuleAlias`                                                                   |
| View                        | `CreateView`, `DescribeView`, `UpdateViewContent`, `UpdateViewMetadata`, `DeleteView`                                                                                                              |
| Workspace                   | `CreateWorkspace`, `DescribeWorkspace`, `UpdateWorkspaceMetadata`, `UpdateWorkspaceTheme`, `DeleteWorkspace`                                                                                       |
