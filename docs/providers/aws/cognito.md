# AWS Cognito

An Amazon Cognito user pool stores the users of your app and signs them in. It gives an app tokens, which your API can check. An identity pool exchanges such a token for temporary AWS credentials.

| Class                                                    | Manages                                             | Status |
| :------------------------------------------------------- | :-------------------------------------------------- | :----- |
| [`CognitoUserPool`](#user-pool)                          | The users, and the rules for passwords and sign-ins |        |
| [`CognitoUserPoolClient`](#app-client)                   | An app that signs users in                          |        |
| [`CognitoGroup`](#group)                                 | A group of users                                    |        |
| [`CognitoResourceServer`](#resource-server)              | The scopes of an API                                |        |
| [`CognitoIdentityProvider`](#identity-provider)          | Sign-ins through a service such as Google           |        |
| [`CognitoUserPoolDomain`](#domain)                       | The domain of the sign-in pages                     |        |
| [`CognitoUser`](#user)                                   | A user of a user pool                               |        |
| [`CognitoGroupMembership`](#group-membership)            | A user in a group                                   |        |
| [`CognitoManagedLoginBranding`](#managed-login-branding) | The style of the sign-in pages                      |        |
| [`CognitoIdentityPool`](#identity-pool)                  | AWS credentials for the users of an app             |        |
| [`CognitoIdentityPoolRoles`](#identity-pool-roles)       | The IAM roles of those users                        |        |

Each class was tested on AWS: deploy created the resource, changed it, repaired a change from outside, and destroyed it. A group membership can't change, so its test checked that deploy refuses the change. These parts are untested, and only follow AWS's documentation:

- Identity providers of another type than Google, and a sign-in through any provider
- A domain of your own, and a failover to a second region
- Invitations to new users, and users who sign up with a phone number
- OpenID Connect and SAML providers of an identity pool, and the credentials that users get from it

Cognito user pools are an [optional service](./overview.md#optional-services), so install their package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-cognito-identity-provider")
```

Import the classes from `@notation/aws/resources/cognito-identity-provider`. Identity pools are another service, with their own [package and path](#identity-pool).

## User pool

In this pool for a shop, customers sign up with their email address:

```ts [infra/auth.ts]
import { CognitoUserPool } from "@notation/aws/resources/cognito-identity-provider";

export const customers = new CognitoUserPool("customers", {
  config: {
    PoolName: "shop-customers",
    DeletionProtection: "ACTIVE", // <- Cognito refuses to delete the pool
    UsernameAttributes: ["email"],
    AutoVerifiedAttributes: ["email"],
    Policies: {
      PasswordPolicy: {
        MinimumLength: 12,
        RequireUppercase: true,
        RequireLowercase: true,
        RequireNumbers: true,
        RequireSymbols: false,
      },
    },
    Schema: [{ Name: "team", AttributeDataType: "String", Mutable: true }],
  },
});
```

The outputs are `Id` and `Arn`. Cognito allows several pools with the same name, and deploy always creates a new one. It never takes over a pool that it didn't create.

### Delete a user pool

**Deleting a user pool permanently deletes its users, groups and app clients.** Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss first.

Set `DeletionProtection` to `"ACTIVE"` for a pool with real users. Cognito then refuses the delete, and Notation never turns the protection off itself. To delete the pool, set it to `"INACTIVE"` and deploy, then remove the pool.

Cognito also refuses to delete a pool that has a domain. If you added the domain outside Notation, delete it in Cognito first.

### Settings that can't change

Deploy refuses these changes, because Cognito can't make them in place and a new pool would have none of the users:

- A change to `AliasAttributes`, `UsernameAttributes` or `UsernameConfiguration`
- The removal or a change of an attribute in `Schema`
- A new standard attribute, such as `email`, in the `Schema` of an existing pool

You can add a custom attribute at any time. Leave out the prefix `custom:`, which Cognito adds to the name.

After you set `SmsConfiguration`, Cognito can't turn SMS off for the pool again.

### Settings outside your code

Deploy leaves a setting alone if your code never set it. For example, you can choose the email sender in the Cognito console, and deploy keeps it. If you remove a setting from your code, deploy sets it back to Cognito's default.

`Tags` are different. Deploy removes each tag that isn't in your code, except the `aws:` tags that AWS adds.

For an object such as `LambdaConfig`, deploy compares only the members in your code. If someone adds another trigger outside it, the plan doesn't show that trigger, and deploy keeps it while it changes other settings. **When deploy changes or repairs `LambdaConfig` itself, it removes that trigger.** The same applies to `Policies`, where a change to `PasswordPolicy` removes a `SignInPolicy` that isn't in your code. Put all members that you need in your code.

### Multi-factor authentication

`MfaConfiguration` is `"OFF"`, `"ON"` or `"OPTIONAL"`. **Notation can't turn on authenticator apps, codes by email or passkeys**, because Cognito sets them with a separate call. Turn them on in the Cognito console and leave `MfaConfiguration` out of your code, so that deploy keeps the setting from the console.

If users can start a sign-in with a passkey or a code, also set `Policies.SignInPolicy.AllowedFirstAuthFactors` in your code. Otherwise a later change to `PasswordPolicy` removes it.

### User pool reference

| Parameter                                                     | Description                                                                                                                                                         |
| :------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PoolName`                                                    | Required. 1 to 128 letters, digits, spaces and `_+=,.@-`                                                                                                            |
| `Policies`                                                    | `PasswordPolicy` with the rules above, and optionally `PasswordHistorySize` and `TemporaryPasswordValidityDays`. `SignInPolicy` with `AllowedFirstAuthFactors`      |
| `DeletionProtection`                                          | `"ACTIVE"` or `"INACTIVE"`                                                                                                                                          |
| `UsernameAttributes`                                          | `"email"` or `"phone_number"`, with which users sign up instead of a username                                                                                       |
| `AliasAttributes`                                             | `"email"`, `"phone_number"` or `"preferred_username"`, with which users can also sign in                                                                            |
| `UsernameConfiguration`                                       | `CaseSensitive`                                                                                                                                                     |
| `Schema`                                                      | Up to 50 attributes. Each has a `Name` and an `AttributeDataType`, and can have `Mutable`, `Required`, `StringAttributeConstraints` or `NumberAttributeConstraints` |
| `AutoVerifiedAttributes`                                      | `"email"` or `"phone_number"`, to which Cognito sends a code                                                                                                        |
| `UserAttributeUpdateSettings`                                 | The attributes that a user must verify before a change                                                                                                              |
| `AccountRecoverySetting`                                      | Up to 2 `RecoveryMechanisms` for a lost password                                                                                                                    |
| `AdminCreateUserConfig`                                       | `AllowAdminCreateUserOnly`, and the message that invites a user                                                                                                     |
| `LambdaConfig`                                                | The ARNs of the functions that Cognito calls, such as `PreSignUp`. Each function also needs a [`LambdaPermission`](./lambda.md) for Cognito                         |
| `EmailConfiguration`, `SmsConfiguration`                      | How Cognito sends messages                                                                                                                                          |
| `VerificationMessageTemplate`, `SmsAuthenticationMessage`     | The messages with a code. `{####}` stands for the code                                                                                                              |
| `MfaConfiguration`, `DeviceConfiguration`                     | Multi-factor authentication and remembered devices                                                                                                                  |
| `UserPoolTier`                                                | `"LITE"`, `"ESSENTIALS"` or `"PLUS"`, which decides the features and the price                                                                                      |
| `UserPoolAddOns`                                              | `AdvancedSecurityMode` for threat protection                                                                                                                        |
| `DcrConfiguration`                                            | Whether apps can register their own clients                                                                                                                         |
| `KeyConfiguration`, `IssuerConfiguration`, `AcrConfiguration` | The encryption key, the issuer of the tokens, and names for authentication levels                                                                                   |
| `Tags`                                                        | Up to 50 tags as an object. A key can't start with `aws:`                                                                                                           |

## App client

An app client is an app that signs in the users of a pool. This one is the shop's website:

```ts [infra/auth.ts]
import { CognitoUserPoolClient } from "@notation/aws/resources/cognito-identity-provider";

export const website = new CognitoUserPoolClient("website", {
  config: {
    UserPoolId: customers.outputRef("Id"),
    ClientName: "website",
    ExplicitAuthFlows: ["ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"],
    PreventUserExistenceErrors: "ENABLED",
  },
});
```

The app needs the output `ClientId`.

Set `GenerateSecret` to `true` for an app that runs on a server. **Notation doesn't return the secret or store it in state.** Copy it from the Cognito console, or read it with `DescribeUserPoolClient`.

A change of `GenerateSecret` or `UserPoolId` replaces the client, which then has a new `ClientId` and a new secret. Apps with the old ones can't sign users in, so deploy refuses the change unless you pass `--override-loss-protection`.

The other settings work as they do for the pool. Deploy leaves a setting alone if your code never set it.

| Parameter                                                                              | Description                                                                                   |
| :------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------- |
| `UserPoolId`, `ClientName`                                                             | Required                                                                                      |
| `GenerateSecret`                                                                       | Whether the client has a secret. Defaults to `false`                                          |
| `ExplicitAuthFlows`                                                                    | The ways to sign in with the AWS SDK, such as `"ALLOW_USER_SRP_AUTH"`                         |
| `SupportedIdentityProviders`                                                           | `"COGNITO"` for the users of the pool, and the names of [other providers](#identity-provider) |
| `AllowedOAuthFlowsUserPoolClient`                                                      | Whether the client can use the OAuth settings                                                 |
| `AllowedOAuthFlows`                                                                    | `"code"` and `"implicit"`, or only `"client_credentials"`                                     |
| `AllowedOAuthScopes`                                                                   | Up to 50 scopes, such as `"openid"`                                                           |
| `CallbackURLs`, `LogoutURLs`, `DefaultRedirectURI`                                     | Where Cognito can send the user. The default must be one of the `CallbackURLs`                |
| `AccessTokenValidity`, `IdTokenValidity`, `RefreshTokenValidity`, `TokenValidityUnits` | How long the tokens are valid, and the unit of each                                           |
| `RefreshTokenRotation`, `EnableTokenRevocation`                                        | Whether a refresh token is used once, and whether it can be revoked                           |
| `ReadAttributes`, `WriteAttributes`                                                    | The user attributes that the app can read and change                                          |
| `PreventUserExistenceErrors`                                                           | `"ENABLED"` hides from a sign-in whether the user exists                                      |
| `AuthSessionValidity`                                                                  | 3 to 15 minutes for each step of a sign-in                                                    |
| `EnablePropagateAdditionalUserContextData`, `AnalyticsConfiguration`                   | Data for threat protection and Amazon Pinpoint                                                |

Notation doesn't manage a secret of your own or secrets in AWS Secrets Manager.

## Group

Cognito writes the groups of a user into the tokens, so an API can check them. This group is for the shop's staff:

```ts [infra/auth.ts]
import { CognitoGroup } from "@notation/aws/resources/cognito-identity-provider";

export const staff = new CognitoGroup("staff", {
  config: {
    UserPoolId: customers.outputRef("Id"),
    GroupName: "staff",
    Precedence: 10, // <- a group with a lower number goes first
  },
});
```

A group can also have a `Description` and a `RoleArn`, the IAM role that its members prefer.

To add a member, declare a [group membership](#group-membership). **If you delete a group or change its `GroupName` or `UserPoolId`, its users are no longer in a group.** Deploy refuses such a change unless you pass `--override-loss-protection`, and asks you to approve a delete.

Deploy refuses to remove `RoleArn` or `Precedence` from a group, because AWS's documentation doesn't say that Cognito then clears it. Set another value, or declare another group.

## Resource server

A resource server is an API that accepts the pool's access tokens, with the scopes that an app can ask for. This one is for the shop's orders:

```ts [infra/auth.ts]
import { CognitoResourceServer } from "@notation/aws/resources/cognito-identity-provider";

export const orders = new CognitoResourceServer("orders", {
  config: {
    UserPoolId: customers.outputRef("Id"),
    Identifier: "https://orders.shop.example",
    Name: "Orders",
    Scopes: [{ ScopeName: "read", ScopeDescription: "Read orders" }],
  },
});
```

An app client asks for the scope as `https://orders.shop.example/read`. Cognito refuses a client with a scope that doesn't exist yet, so add `dependencies: { orders }` next to the client's `config`. Deploy then creates the resource server first.

If you remove a scope or the resource server, apps can't get new tokens with that scope.

Deploy changes `Name` and `Scopes` in place, and asks you to approve a replacement for a new `Identifier` or `UserPoolId`. `Scopes` holds all the scopes, up to 100, so deploy removes one that someone else added.

## Identity provider

An identity provider lets users sign in through another service. With this one they use their Google account:

```ts [infra/auth.ts]
import { CognitoIdentityProvider } from "@notation/aws/resources/cognito-identity-provider";
import { sources } from "@notation/std/resources";

const googleSecret = new sources.Env("google-secret", {
  config: { key: "GOOGLE_CLIENT_SECRET" },
});

export const google = new CognitoIdentityProvider("google", {
  config: {
    UserPoolId: customers.outputRef("Id"),
    ProviderName: "Google",
    ProviderType: "Google",
    ProviderDetails: {
      client_id: "1234.apps.googleusercontent.com",
      client_secret: googleSecret.credentials.value, // <- stays out of state
      authorize_scopes: "openid email",
    },
    AttributeMapping: { email: "email" },
  },
});
```

`ProviderType` is `"Google"`, `"Facebook"`, `"LoginWithAmazon"`, `"SignInWithApple"`, `"OIDC"` or `"SAML"`, and decides the keys of `ProviderDetails`. Optional parameters are `AttributeMapping`, `IdpIdentifiers` and `AcrMapping`.

Cognito adds a mapping for `username` to `AttributeMapping`. Deploy keeps it, also when you remove `AttributeMapping` from your code.

Deploy refuses to replace an identity provider, which a change of `ProviderName`, `ProviderType` or `UserPoolId` would do. **Until the new provider exists, users couldn't sign in through the service, and under another name they would get new accounts.** To add another provider, declare it with its own ID.

State has a [hash](../../core/state.md#secret-values) of each value of `ProviderDetails` that isn't a credential. Plans and logs hide them all. Deploy can't see a change to `ProviderDetails` that was made outside Notation.

## Domain

The sign-in pages and the OAuth endpoints of a pool need a domain. This one uses a prefix on Cognito's own domain:

```ts [infra/auth.ts]
import { CognitoUserPoolDomain } from "@notation/aws/resources/cognito-identity-provider";

export const login = new CognitoUserPoolDomain("login", {
  config: {
    UserPoolId: customers.outputRef("Id"),
    Domain: "shop-login",
    ManagedLoginVersion: 1, // <- 2 needs the tier ESSENTIALS or PLUS
  },
});
```

For a domain of your own, set `Domain` to the whole name and `CustomDomainConfig` to a `CertificateArn` from `us-east-1`. Its parent domain needs a DNS A record. Then point a DNS alias for the domain to the output `CloudFrontDistribution`.

Deploy waits until the domain is active, which can take minutes. A new certificate can take up to an hour, so deploy can stop before the domain is ready. Run it again later.

`Routing` sets a second region to fail over to. Deploy refuses to remove `ManagedLoginVersion`, because Cognito keeps the old version. It also refuses to remove `CustomDomainConfig` or `Routing`, because AWS's documentation doesn't say that Cognito then clears it.

**If you delete the domain, the sign-in pages and the OAuth endpoints stop working.** A change of `Domain` or `UserPoolId` would replace the domain, so deploy refuses it. To change the domain anyway, remove the resource from your code and deploy, then declare the new domain and deploy again.

## User

Usually people sign up themselves. Declare a user for an account that must always exist, such as the first administrator:

```ts [infra/auth.ts]
import { CognitoUser } from "@notation/aws/resources/cognito-identity-provider";

export const admin = new CognitoUser("admin", {
  config: {
    UserPoolId: customers.outputRef("Id"),
    Username: "ada@shop.example",
    Attributes: { email: "ada@shop.example", email_verified: "true" },
  },
});
```

Cognito sends the user an invitation with a temporary password. The output `Id` is the username in Cognito. In a pool whose users sign up with an email address, Cognito makes up that username, so use `Id` wherever another resource needs the user.

**Destroying a user permanently deletes the account, its password and its attributes.** Deploy asks for approval first. It refuses a change of `Username` or `UserPoolId`, because a new user would have none of these.

| Parameter                | Description                                                                      |
| :----------------------- | :------------------------------------------------------------------------------- |
| `UserPoolId`, `Username` | Required                                                                         |
| `Attributes`             | The attributes by name. A custom attribute starts with `custom:`                 |
| `Enabled`                | Whether the user can sign in. Deploy leaves it alone if your code doesn't set it |
| `TemporaryPassword`      | The password for the first sign-in, as a credential                              |
| `MessageAction`          | `"SUPPRESS"` sends no invitation                                                 |
| `DesiredDeliveryMediums` | `"EMAIL"` or `"SMS"` for the invitation. Cognito's default is SMS                |

Cognito uses the last three only when it creates the user. A later change to them does nothing in Cognito.

**State stores the attributes as plain text**, and plans can show them. Don't put a secret in an attribute.

### Attributes that the user changes

Deploy compares only the attributes in your code. **If the user changes one of these, the next deploy changes it back.** Leave out an attribute that the user controls. If you remove an attribute from your code, deploy deletes it in Cognito.

Cognito marks a new email address or phone number as unverified. If `email_verified` is in your code, deploy sends it together with the new address. Set it to `"true"` only if the address belongs to the user, because Cognito can reset a password through it.

### Temporary password

Notation accepts `TemporaryPassword` only as a credential, because state would store plain text:

```ts [infra/auth.ts]
import { sources } from "@notation/std/resources";

const password = new sources.Env("admin-password", {
  config: { key: "ADMIN_TEMPORARY_PASSWORD" },
});

// In the config of the user:
TemporaryPassword: password.credentials.value,
```

### Limits of a user

- Cognito counts each user that deploy reads as an active user of the month, which can cost money.
- In a pool whose users sign up with an email address, a new user's `email` must be the same as `Username`. You can change `email` later, but not remove it. If someone then deletes the user in Cognito, deploy can't create it again until you set `email` back to `Username`.
- If another user already has the email address or phone number, deploy fails. Notation doesn't take the address from that user, so it has no `ForceAliasCreation`.
- Notation leaves out `ValidationData` and `ClientMetadata`, because they go to your Lambda triggers and can hold secrets. It can't send an invitation again.

## Group membership

This puts the administrator in the [group](#group) `staff`:

```ts [infra/auth.ts]
import { CognitoGroupMembership } from "@notation/aws/resources/cognito-identity-provider";

export const adminIsStaff = new CognitoGroupMembership("admin:staff", {
  config: {
    UserPoolId: customers.outputRef("Id"),
    GroupName: staff.outputRef("GroupName"),
    Username: admin.outputRef("Id"), // <- the username in Cognito
  },
});
```

All three parameters are required. Deploy refuses to change them, because that would take the user out of the old group, and take away the access that the group gives. To move a user to another group, declare another membership with its own ID, and remove the old one. Do the same if someone deleted the user in Cognito and deploy created it again with a new `Id`.

If someone removes the user from the group, the next deploy adds them again. A user gets or loses the group in their tokens at the next sign-in or refresh.

## Managed login branding

Managed login is the newer version of Cognito's sign-in pages, which needs `ManagedLoginVersion: 2` in the [domain](#domain). Its branding is the style of the pages for one app client:

```ts [infra/auth.ts]
import { readFileSync } from "node:fs";
import { CognitoManagedLoginBranding } from "@notation/aws/resources/cognito-identity-provider";

export const style = new CognitoManagedLoginBranding("style", {
  config: {
    UserPoolId: customers.outputRef("Id"),
    ClientId: website.outputRef("ClientId"),
    Settings: { categories: { global: { colorSchemeMode: "LIGHT" } } },
    Assets: [
      {
        Category: "FORM_LOGO",
        ColorMode: "LIGHT",
        Extension: "SVG",
        Bytes: readFileSync("assets/logo.svg").toString("base64"),
      },
    ],
  },
});
```

`Settings` is the JSON that the editor in the Cognito console exports. **Put all the settings that you need in it, because an update replaces the whole JSON.** If your code never had `Settings`, a new style looks like Cognito's own, and deploy keeps what someone sets in the editor. If you remove `Settings` from a style without `Assets`, deploy goes back to Cognito's own style.

`Assets` has up to 40 images, one for each `Category` and `ColorMode`. An image can have 1,000,000 bytes, and `Bytes` is the file as Base64. State stores the images, but plans and logs hide them. **Images need `Settings`**, because Cognito's own style can't have images. Deploy refuses `Assets` without `Settings`.

Deploy also refuses these changes, because Cognito keeps the old value:

- To remove an image. Set another one for the same `Category` and `ColorMode`.
- To remove `ManagedLoginBrandingName`. Set another name.

Deploy doesn't show an image that someone else added. A client can have one style, and deploy refuses a change of `UserPoolId` or `ClientId`, which would delete it. **If you destroy the style, the managed sign-in pages of the client don't work until it has a new one.** Deploy asks for approval first.

## Identity pool

An identity pool gives the users of an app temporary AWS credentials, for example to upload a photo to S3. It is a service of its own, so install its package:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-cognito-identity")
```

Import its classes from `@notation/aws/resources/cognito-identity`. This pool accepts the users of the shop's user pool:

```ts [infra/auth.ts]
import { CognitoIdentityPool } from "@notation/aws/resources/cognito-identity";

export const identities = new CognitoIdentityPool("identities", {
  config: {
    IdentityPoolName: "shop-customers",
    AllowUnauthenticatedIdentities: false, // <- no credentials for guests
    CognitoIdentityProviders: [
      {
        ProviderName: customers
          .outputRef("Id")
          .map((id) => `cognito-idp.eu-west-1.amazonaws.com/${id}`),
        ClientId: website.outputRef("ClientId"),
        ServerSideTokenCheck: true,
      },
    ],
  },
});
```

The output is `IdentityPoolId`. Cognito allows several pools with the same name, and deploy never takes over one that it didn't create.

**Destroying an identity pool permanently deletes the identities of its users**, and the data that they stored with Cognito Sync. In another pool they get new identity IDs, so an app can't find what it stored under the old ones. Deploy asks for approval before it deletes the pool, and refuses to replace it.

| Parameter                                       | Description                                                                                       |
| :---------------------------------------------- | :------------------------------------------------------------------------------------------------ |
| `IdentityPoolName`                              | Required                                                                                          |
| `AllowUnauthenticatedIdentities`                | Required. `true` gives AWS credentials to anyone who knows the ID of the pool                     |
| `CognitoIdentityProviders`                      | User pools and their app clients. `ServerSideTokenCheck` refuses users who signed out             |
| `SupportedLoginProviders`                       | The ID of your app at each public provider, such as `{ "graph.facebook.com": "1234" }`            |
| `OpenIdConnectProviderARNs`, `SamlProviderARNs` | Providers in IAM                                                                                  |
| `DeveloperProviderName`                         | The name under which your own backend signs users in. You can add it, but not change or remove it |
| `AllowClassicFlow`                              | Whether an app can use the older flow, which calls AWS STS itself                                 |
| `Tags`                                          | Tags as an object                                                                                 |

Deploy leaves a setting alone if your code never set it. If you remove a setting, deploy removes it in Cognito too. `SupportedLoginProviders` takes the IDs of your apps, and never their secrets.

## Identity pool roles

The users of an identity pool get no credentials until the pool has IAM roles:

```ts [infra/auth.ts]
import { CognitoIdentityPoolRoles } from "@notation/aws/resources/cognito-identity";

export const customerRoles = new CognitoIdentityPoolRoles("customer-roles", {
  config: {
    IdentityPoolId: identities.outputRef("IdentityPoolId"),
    Roles: { authenticated: "arn:aws:iam::123456789012:role/shop-customer" },
  },
});
```

The trust policy of the role must allow `cognito-identity.amazonaws.com` to assume it, and only for this pool. Compare `cognito-identity.amazonaws.com:aud` with the ID of the pool.

`Roles` has the role of `authenticated` users, of `unauthenticated` guests, or both. `RoleMappings` chooses another role by the token of the user. Its keys are providers. For a user pool, the key is the `ProviderName` above, a colon and the `ClientId`. Each mapping has the `Type` `"Token"` or `"Rules"`, and an `AmbiguousRoleResolution`, which is `"AuthenticatedRole"` or `"Deny"`. Cognito accepts `"Token"` only for a user pool. `"Rules"` also needs a `RulesConfiguration`.

A pool has one set of roles, so deploy removes a role or a mapping that isn't in your code. Destroying the resource removes them all, and the users get no new credentials. For the same reason, deploy refuses to change `IdentityPoolId`. To give roles to another pool, declare them with their own ID.

## Resources that already exist

Deploy fails if the pool already has a group, a resource server, an identity provider or a user with the name, or if the domain is taken. It also fails if the user is already in the group, if the app client has a style, or if the identity pool has roles. It never takes over or deletes one that it didn't create.

There is an exception. Cognito has no call that only creates a membership or the roles of an identity pool. If someone else adds one in the moment between deploy's check and its write, deploy takes over the membership, or replaces the roles.

If a deploy stops while it creates a resource, Notation can't tell whether Cognito made it. Check it in Cognito, and delete it only if that deploy created it. Then run the command again (see [Recovery](../../core/recovery.md#unfinished-creates)).

## AWS permissions

The identity that deploys needs these actions for each resource that you use. Those of the identity pool and its roles start with `cognito-identity:`, and all others with `cognito-idp:`.

| Resource               | Actions                                                                                                                                               |
| :--------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- |
| User pool              | `CreateUserPool`, `DescribeUserPool`, `UpdateUserPool`, `AddCustomAttributes`, `DeleteUserPool`, `TagResource`, `UntagResource`                       |
| App client             | `CreateUserPoolClient`, `DescribeUserPoolClient`, `UpdateUserPoolClient`, `DeleteUserPoolClient`                                                      |
| Group                  | `CreateGroup`, `GetGroup`, `UpdateGroup`, `DeleteGroup`                                                                                               |
| Resource server        | `CreateResourceServer`, `DescribeResourceServer`, `UpdateResourceServer`, `DeleteResourceServer`                                                      |
| Identity provider      | `CreateIdentityProvider`, `DescribeIdentityProvider`, `UpdateIdentityProvider`, `DeleteIdentityProvider`                                              |
| Domain                 | `CreateUserPoolDomain`, `DescribeUserPoolDomain`, `UpdateUserPoolDomain`, `DeleteUserPoolDomain`                                                      |
| User                   | `AdminCreateUser`, `AdminGetUser`, `AdminUpdateUserAttributes`, `AdminDeleteUserAttributes`, `AdminEnableUser`, `AdminDisableUser`, `AdminDeleteUser` |
| Group membership       | `AdminAddUserToGroup`, `AdminListGroupsForUser`, `AdminRemoveUserFromGroup`                                                                           |
| Managed login branding | `CreateManagedLoginBranding`, `DescribeManagedLoginBranding`, `UpdateManagedLoginBranding`, `DeleteManagedLoginBranding`                              |
| Identity pool          | `CreateIdentityPool`, `DescribeIdentityPool`, `UpdateIdentityPool`, `DeleteIdentityPool`, `TagResource`, `UntagResource`                              |
| Identity pool roles    | `GetIdentityPoolRoles`, `SetIdentityPoolRoles`                                                                                                        |

Deploy also needs `iam:PassRole` for a role in `SmsConfiguration`, `AnalyticsConfiguration`, the `RoleArn` of a group, or the roles of an identity pool.
