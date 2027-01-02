# Amazon Q Business

Amazon Q Business answers questions from the documents of a company. An application holds everything else: an index stores the documents, a retriever searches the index, and a web experience is the website where people ask their questions.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                | Manages                                             | Status       |
| :------------------------------------------------------------------- | :-------------------------------------------------- | :----------- |
| [`QBusinessApplication`](#application)                               | An application and its chat features                | **Untested** |
| [`QBusinessIndex`](#index)                                           | The store of documents that an application searches | **Untested** |
| [`QBusinessRetriever`](#retriever)                                   | The connection from an application to an index      | **Untested** |
| [`QBusinessPlugin`](#plugin)                                         | A tool that the assistant can call, such as Jira    | **Untested** |
| [`QBusinessChatResponseConfiguration`](#chat-response-configuration) | Instructions for the style of the answers           | **Untested** |
| [`QBusinessGroup`](#group)                                           | The members of a group of a data source             | **Untested** |
| [`QBusinessDataAccessor`](#data-accessor)                            | The access of a software vendor to an application   | **Untested** |
| [`QBusinessWebExperience`](#web-experience)                          | The chat website of an application                  | **Untested** |

Amazon Q Business is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-qbusiness")
```

Import the classes from the path of the service, `@notation/aws/resources/qbusiness`.

**Notation doesn't manage data sources**, which copy documents into an index. Their configuration depends on the connector, and it could hold a secret that state would store as plain text. Create them outside Notation.

## Application

Users of this application sign in with an OpenID Connect provider:

```ts [infra/assistant.ts]
import { QBusinessApplication } from "@notation/aws/resources/qbusiness";

const assistant = new QBusinessApplication("assistant", {
  config: {
    DisplayName: "shop-assistant",
    IdentityType: "AWS_IAM_IDP_OIDC",
    IamIdentityProviderArn:
      "arn:aws:iam::123456789012:oidc-provider/login.example.com",
    ClientIdsForOIDC: ["shop-assistant"],
    AttachmentsConfiguration: { attachmentsControlMode: "ENABLED" },
  },
});
```

**Destroying an application deletes its indexes, documents and conversations.**

- `IdentityType`, `IamIdentityProviderArn`, `ClientIdsForOIDC`, `EncryptionConfiguration` and `QuickSightConfiguration` can't change.
- Once you set another parameter, deploy refuses to remove it, because AWS doesn't document how to. Set another value instead.
- Without `RoleArn`, AWS uses a service-linked role.
- Deploy can't detect whether someone else changed `IdentityCenterInstanceArn`.
- The class has no parameter for automatic subscriptions, which AWS takes only in an update. AWS doesn't say whether another update keeps them, so check them after you change the application.

## Index

```ts [infra/assistant.ts]
import { QBusinessIndex } from "@notation/aws/resources/qbusiness";

const handbook = new QBusinessIndex("assistant:handbook", {
  config: {
    ApplicationId: assistant.outputRef("ApplicationId"),
    DisplayName: "staff-handbook",
    Type: "STARTER",
    CapacityConfiguration: { units: 1 },
  },
});
```

**An index costs money while it exists, and destroying it deletes its documents.** `ApplicationId` and `Type` can't change. Deploy refuses to remove `Description` and `CapacityConfiguration` once they are set.

The class has no parameter for the document attributes of an index, such as which ones users can search by. AWS doesn't say whether an update of the index keeps them, so check them after you change it.

## Retriever

```ts [infra/assistant.ts]
import { QBusinessRetriever } from "@notation/aws/resources/qbusiness";

export const search = new QBusinessRetriever("assistant:search", {
  config: {
    ApplicationId: assistant.outputRef("ApplicationId"),
    DisplayName: "staff-handbook",
    Type: "NATIVE_INDEX",
    Configuration: {
      nativeIndexConfiguration: { indexId: handbook.outputRef("IndexId") },
    },
  },
});
```

To search an Amazon Kendra index instead, set `Type` to `"KENDRA_INDEX"` and use `kendraIndexConfiguration`. `ApplicationId` and `Type` can't change. Deploy refuses to remove `RoleArn` once it is set.

## Plugin

This plugin calls an API that an OpenAPI file in S3 describes:

```ts [infra/assistant.ts]
import { QBusinessPlugin } from "@notation/aws/resources/qbusiness";

export const orders = new QBusinessPlugin("assistant:orders", {
  config: {
    ApplicationId: assistant.outputRef("ApplicationId"),
    DisplayName: "orders",
    Type: "CUSTOM",
    AuthConfiguration: { noAuthConfiguration: {} },
    CustomPluginConfiguration: {
      description: "Finds the orders of a customer",
      apiSchemaType: "OPEN_API_V3",
      apiSchema: { s3: { bucket: "shop-apis", key: "orders.yaml" } },
    },
  },
});
```

- Put the credentials of a plugin in Secrets Manager, and set `AuthConfiguration` to the ARN of the secret.
- **The class refuses an OpenAPI file in `apiSchema.payload`**, because the file could contain a secret, and state would store it as plain text. Use a file in S3. Deploy doesn't notice when the content of that file changes.
- `ApplicationId` and `Type` can't change. Deploy refuses to remove `ServerUrl` and `CustomPluginConfiguration` once they are set.
- The class has no parameter to turn a plugin off. AWS doesn't say whether an update keeps a plugin off that you turned off elsewhere.

## Chat response configuration

```ts [infra/assistant.ts]
import { QBusinessChatResponseConfiguration } from "@notation/aws/resources/qbusiness";

export const style = new QBusinessChatResponseConfiguration("assistant:style", {
  config: {
    ApplicationId: assistant.outputRef("ApplicationId"),
    DisplayName: "short-answers",
    ResponseConfigurations: {
      ALL: {
        instructionCollection: { responseLength: "Two sentences at most" },
      },
    },
  },
});
```

`ALL` is the only key that `ResponseConfigurations` can have. Deploy can't detect whether someone else changed the instructions. `ApplicationId` can't change.

## Group

A group says which users can see the documents that a data source shares with it:

```ts [infra/assistant.ts]
import { QBusinessGroup } from "@notation/aws/resources/qbusiness";

export const managers = new QBusinessGroup("assistant:managers", {
  config: {
    ApplicationId: assistant.outputRef("ApplicationId"),
    IndexId: handbook.outputRef("IndexId"),
    DataSourceId: "b2c3d4e5-6789-01ab-cdef-222233334444",
    GroupName: "managers",
    Type: "DATASOURCE",
    GroupMembers: { memberUsers: [{ userId: "ana@example.com" }] },
  },
});
```

**Destroying a group takes away the access that its members have through it.**

- `DataSourceId` is required, so the class can't manage a group that belongs to a whole index.
- For a long list of members, use a file in S3 with `s3PathForGroupMembers`, and set `RoleArn` to a role that can read it. Deploy doesn't notice when the content of the file changes, and refuses to remove `RoleArn` once it is set.
- AWS doesn't return the members or the role, so deploy can't detect whether someone else changed them.
- Deploy refuses a group that already exists. If someone else creates the group between this check and the create, deploy overwrites its members.
- Only `GroupMembers` and `RoleArn` can change.

## Data accessor

A data accessor lets a software vendor (ISV) search the documents of your application. AWS also creates an IAM Identity Center application for the vendor:

```ts [infra/assistant.ts]
import { QBusinessDataAccessor } from "@notation/aws/resources/qbusiness";

export const vendor = new QBusinessDataAccessor("assistant:vendor", {
  config: {
    ApplicationId: assistant.outputRef("ApplicationId"),
    DisplayName: "helpdesk-vendor",
    Principal: "arn:aws:iam::210987654321:role/helpdesk",
    ActionConfigurations: [
      {
        action: "qbusiness:SearchRelevantContent",
        filterConfiguration: {
          documentAttributeFilter: {
            equalsTo: { name: "audience", value: { stringValue: "public" } },
          },
        },
      },
    ],
  },
});
```

The vendor also needs a permission of the application, and users of its Identity Center application. Add both outside Notation.

- **A filter can't contain `andAllFilters`, `orAllFilters` or `notFilter`**, because the blueprint doesn't describe their shape.
- **Don't add such a filter to this accessor outside Notation.** Deploy can't see it, and the next update can remove it, which gives the vendor access to more documents.
- `ApplicationId` and `Principal` can't change. Deploy refuses to remove `AuthenticationDetail` once it is set.
- Destroying the accessor deletes the Identity Center application and ends the access of the vendor.

## Web experience

Users of this website sign in with an OpenID Connect provider:

```ts [infra/assistant.ts]
import { QBusinessWebExperience } from "@notation/aws/resources/qbusiness";

export const website = new QBusinessWebExperience("assistant:website", {
  config: {
    ApplicationId: assistant.outputRef("ApplicationId"),
    Title: "Shop assistant",
    Subtitle: "Answers from the staff handbook",
    WelcomeMessage: "What would you like to know?",
    SamplePromptsControlMode: "ENABLED",
    Origins: [],
    RoleArn: "arn:aws:iam::123456789012:role/shop-assistant-web",
    IdentityProviderConfiguration: {
      openIDConnectConfiguration: {
        secretsArn:
          "arn:aws:secretsmanager:eu-west-1:123456789012:secret:shop-oidc-a1b2c3",
        secretsRole: "arn:aws:iam::123456789012:role/shop-assistant-oidc",
      },
    },
    BrowserExtensionConfiguration: { enabledBrowserExtensions: [] },
    CustomizationConfiguration: {},
  },
});
```

**This only works with an external identity provider.** `IdentityProviderConfiguration` is required, so you can't use the class for IAM Identity Center or anonymous access.

All parameters except `Tags` are required, because AWS doesn't document whether an update that leaves one out also clears it. All of them except `ApplicationId` can change.

| Parameter                             | Description                                                                                  |
| :------------------------------------ | :------------------------------------------------------------------------------------------- |
| `Title`, `Subtitle`, `WelcomeMessage` | Text on the website. It can be empty                                                         |
| `SamplePromptsControlMode`            | `"ENABLED"` or `"DISABLED"`                                                                  |
| `Origins`                             | Up to 10 websites that can embed this one, such as `https://intranet.example.com`            |
| `RoleArn`                             | The IAM role of the web experience                                                           |
| `IdentityProviderConfiguration`       | `openIDConnectConfiguration`, or `samlConfiguration` with an `authenticationUrl`             |
| `BrowserExtensionConfiguration`       | `enabledBrowserExtensions` has `"FIREFOX"`, `"CHROME"`, both or none                         |
| `CustomizationConfiguration`          | `customCSSUrl`, `logoUrl`, `fontUrl` and `faviconUrl`. To remove a file, set its URL to `""` |

Deploy waits while the status is `CREATING`. It doesn't wait if the status is `PENDING_AUTH_CONFIG`, so check in the AWS console that the website is active.

If you remove it from your code, deploy deletes the website and its address stops working. The application and its documents stay.

## Permissions

| Resource                    | Permissions of `qbusiness`                                                                                                              |
| :-------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------- |
| Application                 | `CreateApplication`, `GetApplication`, `UpdateApplication`, `DeleteApplication`                                                         |
| Index                       | `CreateIndex`, `GetIndex`, `UpdateIndex`, `DeleteIndex`                                                                                 |
| Retriever                   | `CreateRetriever`, `GetRetriever`, `UpdateRetriever`, `DeleteRetriever`                                                                 |
| Plugin                      | `CreatePlugin`, `GetPlugin`, `UpdatePlugin`, `DeletePlugin`                                                                             |
| Chat response configuration | `CreateChatResponseConfiguration`, `GetChatResponseConfiguration`, `UpdateChatResponseConfiguration`, `DeleteChatResponseConfiguration` |
| Group                       | `PutGroup`, `GetGroup`, `DeleteGroup`                                                                                                   |
| Data accessor               | `CreateDataAccessor`, `GetDataAccessor`, `UpdateDataAccessor`, `DeleteDataAccessor`                                                     |
| Web experience              | `CreateWebExperience`, `GetWebExperience`, `UpdateWebExperience`, `DeleteWebExperience`                                                 |

All of them except the group also need `ListTagsForResource`, `TagResource` and `UntagResource`. A resource with a role needs `iam:PassRole` for that role, and a data accessor with a trusted token issuer needs `CreateDataAccessorWithTti`.
