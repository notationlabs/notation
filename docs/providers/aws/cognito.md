# AWS Cognito

An Amazon Cognito user pool stores the users of your app and signs them in. It gives an app tokens, which your API can check.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`CognitoUserPool`](#user-pool) | The users, and the rules for passwords and sign-ins | |
| [`CognitoUserPoolClient`](#app-client) | An app that signs users in | |
| [`CognitoGroup`](#group) | A group of users | |
| [`CognitoResourceServer`](#resource-server) | The scopes of an API | |
| [`CognitoIdentityProvider`](#identity-provider) | Sign-ins through a service such as Google | **Untested** |
| [`CognitoUserPoolDomain`](#domain) | The domain of the sign-in pages | **Untested** |

> **Untested resources only follow AWS's documentation.** Try them on a stage without real users first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still update and destroy them.

Cognito user pools are an [optional service](./overview.md#optional-services), so install their package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-cognito-identity-provider")
```

Import the classes from `@notation/aws/resources/cognito-identity-provider`.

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

| Parameter | Description |
| :--- | :--- |
| `PoolName` | Required. 1 to 128 letters, digits, spaces and `_+=,.@-` |
| `Policies` | `PasswordPolicy` with the rules above, and optionally `PasswordHistorySize` and `TemporaryPasswordValidityDays`. `SignInPolicy` with `AllowedFirstAuthFactors` |
| `DeletionProtection` | `"ACTIVE"` or `"INACTIVE"` |
| `UsernameAttributes` | `"email"` or `"phone_number"`, with which users sign up instead of a username |
| `AliasAttributes` | `"email"`, `"phone_number"` or `"preferred_username"`, with which users can also sign in |
| `UsernameConfiguration` | `CaseSensitive` |
| `Schema` | Up to 50 attributes. Each has a `Name` and an `AttributeDataType`, and can have `Mutable`, `Required`, `StringAttributeConstraints` or `NumberAttributeConstraints` |
| `AutoVerifiedAttributes` | `"email"` or `"phone_number"`, to which Cognito sends a code |
| `UserAttributeUpdateSettings` | The attributes that a user must verify before a change |
| `AccountRecoverySetting` | Up to 2 `RecoveryMechanisms` for a lost password |
| `AdminCreateUserConfig` | `AllowAdminCreateUserOnly`, and the message that invites a user |
| `LambdaConfig` | The ARNs of the functions that Cognito calls, such as `PreSignUp`. Each function also needs a [`LambdaPermission`](./lambda.md) for Cognito |
| `EmailConfiguration`, `SmsConfiguration` | How Cognito sends messages |
| `VerificationMessageTemplate`, `SmsAuthenticationMessage` | The messages with a code. `{####}` stands for the code |
| `MfaConfiguration`, `DeviceConfiguration` | Multi-factor authentication and remembered devices |
| `UserPoolTier` | `"LITE"`, `"ESSENTIALS"` or `"PLUS"`, which decides the features and the price |
| `UserPoolAddOns` | `AdvancedSecurityMode` for threat protection |
| `DcrConfiguration` | Whether apps can register their own clients |
| `KeyConfiguration`, `IssuerConfiguration`, `AcrConfiguration` | The encryption key, the issuer of the tokens, and names for authentication levels |
| `Tags` | Up to 50 tags as an object. A key can't start with `aws:` |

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

| Parameter | Description |
| :--- | :--- |
| `UserPoolId`, `ClientName` | Required |
| `GenerateSecret` | Whether the client has a secret. Defaults to `false` |
| `ExplicitAuthFlows` | The ways to sign in with the AWS SDK, such as `"ALLOW_USER_SRP_AUTH"` |
| `SupportedIdentityProviders` | `"COGNITO"` for the users of the pool, and the names of [other providers](#identity-provider) |
| `AllowedOAuthFlowsUserPoolClient` | Whether the client can use the OAuth settings |
| `AllowedOAuthFlows` | `"code"` and `"implicit"`, or only `"client_credentials"` |
| `AllowedOAuthScopes` | Up to 50 scopes, such as `"openid"` |
| `CallbackURLs`, `LogoutURLs`, `DefaultRedirectURI` | Where Cognito can send the user. The default must be one of the `CallbackURLs` |
| `AccessTokenValidity`, `IdTokenValidity`, `RefreshTokenValidity`, `TokenValidityUnits` | How long the tokens are valid, and the unit of each |
| `RefreshTokenRotation`, `EnableTokenRevocation` | Whether a refresh token is used once, and whether it can be revoked |
| `ReadAttributes`, `WriteAttributes` | The user attributes that the app can read and change |
| `PreventUserExistenceErrors` | `"ENABLED"` hides from a sign-in whether the user exists |
| `AuthSessionValidity` | 3 to 15 minutes for each step of a sign-in |
| `EnablePropagateAdditionalUserContextData`, `AnalyticsConfiguration` | Data for threat protection and Amazon Pinpoint |

Notation doesn't manage a secret of your own, secrets in AWS Secrets Manager, or the style of the sign-in pages.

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

Notation doesn't manage the members. **If you delete a group or change its `GroupName` or `UserPoolId`, its users are no longer in a group.** Deploy refuses such a change unless you pass `--override-loss-protection`, and asks you to approve a delete.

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

Deploy changes `Name` and `Scopes` in place, and replaces the resource server for a new `Identifier` or `UserPoolId`. `Scopes` holds all the scopes, up to 100, so deploy removes one that someone else added.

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

**State stores a secret that you write as plain text in the config.** Plans and logs hide all values of `ProviderDetails`. Deploy can't see a change to `ProviderDetails` that was made outside Notation.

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

`Routing` sets a second region to fail over to. Deploy refuses to remove `ManagedLoginVersion`, `CustomDomainConfig` or `Routing`, because AWS's documentation doesn't say that Cognito then clears it.

**If you delete the domain, the sign-in pages and the OAuth endpoints stop working.**

## Resources that already exist

Deploy fails if the pool already has a group, a resource server or an identity provider with the name, or if the domain is taken. It never takes over or deletes one that it didn't create.

If a deploy stops while it creates a resource, Notation can't tell whether Cognito made it. Check it in Cognito, and delete it only if that deploy created it. Then run the command again (see [Recovery](../../core/recovery.md#unfinished-creates)).

## AWS permissions

The identity that deploys needs these `cognito-idp` actions for each resource that you use:

| Resource | Actions |
| :--- | :--- |
| User pool | `CreateUserPool`, `DescribeUserPool`, `UpdateUserPool`, `AddCustomAttributes`, `DeleteUserPool`, `TagResource`, `UntagResource` |
| App client | `CreateUserPoolClient`, `DescribeUserPoolClient`, `UpdateUserPoolClient`, `DeleteUserPoolClient` |
| Group | `CreateGroup`, `GetGroup`, `UpdateGroup`, `DeleteGroup` |
| Resource server | `CreateResourceServer`, `DescribeResourceServer`, `UpdateResourceServer`, `DeleteResourceServer` |
| Identity provider | `CreateIdentityProvider`, `DescribeIdentityProvider`, `UpdateIdentityProvider`, `DeleteIdentityProvider` |
| Domain | `CreateUserPoolDomain`, `DescribeUserPoolDomain`, `UpdateUserPoolDomain`, `DeleteUserPoolDomain` |

Deploy also needs `iam:PassRole` for a role in `SmsConfiguration`, `AnalyticsConfiguration` or the `RoleArn` of a group.
