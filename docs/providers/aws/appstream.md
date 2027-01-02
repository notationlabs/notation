# Amazon AppStream 2.0

Amazon AppStream 2.0, which AWS now calls WorkSpaces Applications, streams desktop applications to a browser. Notation manages stacks, which are what users see, and who can use which applications.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without users first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                          | Manages                                                    | Status       |
| :------------------------------------------------------------- | :--------------------------------------------------------- | :----------- |
| [`AppStreamStack`](#stack)                                     | The settings of the streaming sessions of a group of users | **Untested** |
| [`AppStreamStackTheme`](#stack-theme)                          | The logo, title and colors of a stack                      | **Untested** |
| [`AppStreamEntitlement`](#entitlement)                         | Which users see which applications of a stack              | **Untested** |
| [`AppStreamUser`](#user)                                       | An account in the user pool                                | **Untested** |
| [`AppStreamApplicationFleetAssociation`](#associations)        | An application on an Elastic fleet                         | **Untested** |
| [`AppStreamAppBlockBuilderAppBlockAssociation`](#associations) | An app block that a builder packages                       | **Untested** |
| [`AppStreamStackFleetAssociation`](#associations)              | The fleet that runs the sessions of a stack                | **Untested** |
| [`AppStreamImagePermission`](#image-permission)                | Another AWS account that can use a private image           | **Untested** |

AppStream is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-appstream")
```

Import the classes from the path of the service, `@notation/aws/resources/appstream`.

Notation doesn't manage fleets, image builders, images, applications, app blocks, app block builders or directory configurations. Create them outside Notation and use their names and ARNs in your code. Names are fixed, and deploy refuses to take over a resource that already exists.

## Stack

```ts [infra/desktop.ts]
import { AppStreamStack } from "@notation/aws/resources/appstream";

export const design = new AppStreamStack("design", {
  config: {
    Name: "design",
    DisplayName: "Design tools",
    StorageConnectors: [{ ConnectorType: "HOMEFOLDERS" }],
    UserSettings: [
      { Action: "FILE_DOWNLOAD", Permission: "DISABLED" },
      { Action: "FILE_UPLOAD", Permission: "ENABLED" },
    ],
  },
});
```

Connect the stack to a fleet with an [association](#associations). To destroy the stack, first stop its fleets and disassociate them.

**Deploy can't clear most settings of a stack.** It refuses to remove a parameter that was set, except `Description`, `DisplayName` and `Tags`. Set the value that you want instead.

**Check the stack in AWS after you remove an entry of `StorageConnectors` or the `KmsKeyArn` of `AgentAccessConfig`.** AWS has a separate request to remove them, which deploy doesn't send, and it doesn't document whether an update without the entry removes it.

## Stack theme

```ts [infra/desktop.ts]
import { AppStreamStackTheme } from "@notation/aws/resources/appstream";

export const theme = new AppStreamStackTheme("design:theme", {
  config: {
    StackName: design.outputRef("Name"),
    TitleText: "Design tools",
    ThemeStyling: "BLUE",
    OrganizationLogoS3Location: { S3Bucket: "shop-brand", S3Key: "logo.png" },
    FaviconS3Location: { S3Bucket: "shop-brand", S3Key: "favicon.ico" },
  },
});
```

AWS doesn't return the S3 locations of the two images, so deploy doesn't notice if someone changes them. To show a new image, upload it with another key and change `S3Key`. Notation doesn't manage whether the theme is enabled.

## Entitlement

An entitlement gives applications to the users whose SAML attributes match:

```ts [infra/desktop.ts]
import { AppStreamEntitlement } from "@notation/aws/resources/appstream";

export const designers = new AppStreamEntitlement("design:designers", {
  config: {
    StackName: design.outputRef("Name"),
    Name: "designers",
    AppVisibility: "ALL",
    Attributes: [{ Name: "department", Value: "design" }],
  },
});
```

With the `AppVisibility` `"ASSOCIATED"`, users see only the applications that you associate with the entitlement outside Notation.

## User

```ts [infra/desktop.ts]
import { AppStreamUser } from "@notation/aws/resources/appstream";

export const ana = new AppStreamUser("user:ana", {
  config: {
    UserName: "ana@example.com",
    AuthenticationType: "USERPOOL",
    FirstName: "Ana",
  },
});
```

AWS sends the user an email to set a password, unless `MessageAction` is `"SUPPRESS"`. AWS can't change a user, so all parameters are fixed. Destroying the resource deletes the user's account. Notation doesn't enable or disable users, or assign them to stacks.

## Associations

An association connects two things that exist already. This makes an application available on an Elastic fleet:

```ts [infra/desktop.ts]
import { AppStreamApplicationFleetAssociation } from "@notation/aws/resources/appstream";

export const editor = new AppStreamApplicationFleetAssociation(
  "design:editor",
  {
    config: {
      FleetName: "design",
      ApplicationArn:
        "arn:aws:appstream:eu-west-1:123456789012:application/editor",
    },
  },
);
```

`AppStreamAppBlockBuilderAppBlockAssociation` gives an app block to an app block builder. A builder can have one app block at a time. Choose one without an app block, and stop the builder before you destroy the association.

`AppStreamStackFleetAssociation` assigns a fleet to a stack:

```ts [infra/desktop.ts]
import { AppStreamStackFleetAssociation } from "@notation/aws/resources/appstream";

export const designFleet = new AppStreamStackFleetAssociation("design:fleet", {
  config: { StackName: design.outputRef("Name"), FleetName: "design" },
});
```

Deploy refuses an association that already exists. AWS doesn't document what a repeated request does, so if someone else makes the same association while deploy runs, deploy can take it for its own. A later destroy then removes it.

## Image permission

This lets another AWS account use a private image for its fleets:

```ts [infra/desktop.ts]
import { AppStreamImagePermission } from "@notation/aws/resources/appstream";

export const partner = new AppStreamImagePermission("design:partner", {
  config: {
    Name: "design-tools-2027-01",
    SharedAccountId: "210987654321",
    ImagePermissions: { allowFleet: true, allowImageBuilder: false },
  },
});
```

Set both permissions, because each update replaces them together. Deploy refuses an account that already has permissions for the image. If someone else gives them while deploy runs, deploy overwrites them. After a destroy, the account can't use the image anymore.

## Reference

A **fixed** parameter can't change after the resource is created. Deploy refuses the change, and doesn't see one that was made outside your code.

### `AppStreamStack`

| Parameter                        | Description                                                                                  |
| :------------------------------- | :------------------------------------------------------------------------------------------- |
| `Name`                           | Required, fixed                                                                              |
| `DisplayName, Description`       | Texts that users see                                                                         |
| `StorageConnectors`              | Home folders, Google Drive or OneDrive, by `ConnectorType`                                   |
| `UserSettings`                   | What users may do, such as copy, print and download. Each has an `Action` and a `Permission` |
| `ApplicationSettings`            | Whether AppStream keeps the settings that users make in applications                         |
| `AccessEndpoints`                | Up to 4 VPC endpoints that users must connect through                                        |
| `RedirectURL, FeedbackURL`       | Where users go after a session, and to send feedback                                         |
| `EmbedHostDomains`               | Domains that can show a session in an iframe                                                 |
| `StreamingExperienceSettings`    | The `PreferredProtocol`, `"TCP"` or `"UDP"`                                                  |
| `ContentRedirection`             | URLs that open in the user's own browser                                                     |
| `WebAuthnRedirection`            | Whether a session can use the security keys of the user's device                             |
| `AgentAccessConfig`              | What AI agents may do in a session                                                           |
| `StorageConnectorAuthentication` | Whether users sign in to their storage in each session                                       |
| `NetworkOptimizerConfiguration`  | Whether network optimization is on                                                           |
| `Tags`                           | The tags, as an object with a value for each key                                             |

The output is `Arn`. Deploy needs the permissions `CreateStack`, `DescribeStacks`, `UpdateStack` and `DeleteStack` of `appstream`, and `ListTagsForResource`, `TagResource` and `UntagResource` for tags.

### `AppStreamStackTheme`

| Parameter                    | Description                                                                               |
| :--------------------------- | :---------------------------------------------------------------------------------------- |
| `StackName`                  | Required, fixed. A stack has one theme                                                    |
| `TitleText`                  | Required. The title of the browser tab                                                    |
| `ThemeStyling`               | Required. `"LIGHT_BLUE"`, `"BLUE"`, `"PINK"` or `"RED"`                                   |
| `OrganizationLogoS3Location` | Required. `S3Bucket` and `S3Key` of the logo                                              |
| `FaviconS3Location`          | Required. `S3Bucket` and `S3Key` of the icon                                              |
| `FooterLinks`                | Up to 3 links, each with `DisplayName` and `FooterLinkURL`. Once set, it can't be removed |

Deploy needs the permissions `CreateThemeForStack`, `DescribeThemeForStack`, `UpdateThemeForStack` and `DeleteThemeForStack` of `appstream`.

### `AppStreamEntitlement`

| Parameter       | Description                                                                       |
| :-------------- | :-------------------------------------------------------------------------------- |
| `StackName`     | Required, fixed                                                                   |
| `Name`          | Required, fixed                                                                   |
| `AppVisibility` | Required. `"ALL"` or `"ASSOCIATED"`                                               |
| `Attributes`    | Required. The SAML attributes that a user must have, each with `Name` and `Value` |
| `Description`   | Up to 256 characters                                                              |

Deploy needs the permissions `CreateEntitlement`, `DescribeEntitlements`, `UpdateEntitlement` and `DeleteEntitlement` of `appstream`.

### `AppStreamUser`

| Parameter             | Description                                                            |
| :-------------------- | :--------------------------------------------------------------------- |
| `UserName`            | Required, fixed. The email address. Upper and lower case are different |
| `AuthenticationType`  | Required, fixed. Use `"USERPOOL"`                                      |
| `FirstName, LastName` | Fixed                                                                  |
| `MessageAction`       | Fixed. `"SUPPRESS"` sends no welcome email                             |

Deploy needs the permissions `CreateUser`, `DescribeUsers` and `DeleteUser` of `appstream`.

### `AppStreamApplicationFleetAssociation`

| Parameter        | Description     |
| :--------------- | :-------------- |
| `FleetName`      | Required, fixed |
| `ApplicationArn` | Required, fixed |

Deploy needs the permissions `AssociateApplicationFleet`, `DescribeApplicationFleetAssociations` and `DisassociateApplicationFleet` of `appstream`.

### `AppStreamAppBlockBuilderAppBlockAssociation`

| Parameter             | Description     |
| :-------------------- | :-------------- |
| `AppBlockBuilderName` | Required, fixed |
| `AppBlockArn`         | Required, fixed |

Deploy needs the permissions `AssociateAppBlockBuilderAppBlock`, `DescribeAppBlockBuilderAppBlockAssociations` and `DisassociateAppBlockBuilderAppBlock` of `appstream`.

### `AppStreamStackFleetAssociation`

| Parameter   | Description     |
| :---------- | :-------------- |
| `StackName` | Required, fixed |
| `FleetName` | Required, fixed |

Deploy needs the permissions `AssociateFleet`, `ListAssociatedFleets` and `DisassociateFleet` of `appstream`.

### `AppStreamImagePermission`

| Parameter          | Description                                       |
| :----------------- | :------------------------------------------------ |
| `Name`             | Required, fixed. The name of the image            |
| `SharedAccountId`  | Required, fixed. The 12 digits of the AWS account |
| `ImagePermissions` | Required. `allowFleet` and `allowImageBuilder`    |

Deploy needs the permissions `UpdateImagePermissions`, `DescribeImagePermissions` and `DeleteImagePermissions` of `appstream`.
