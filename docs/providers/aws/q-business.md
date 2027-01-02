# Amazon Q Business

Amazon Q Business answers questions from the documents of a company. A web experience is the website where people ask them.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                       | Manages                            | Status       |
| :------------------------------------------ | :--------------------------------- | :----------- |
| [`QBusinessWebExperience`](#web-experience) | The chat website of an application | **Untested** |

Amazon Q Business is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-qbusiness")
```

## Web experience

Notation doesn't manage the application, so create it first and use its ID. Users of this website sign in with an OpenID Connect provider:

```ts [infra/assistant.ts]
import { QBusinessWebExperience } from "@notation/aws/resources/qbusiness";

export const website = new QBusinessWebExperience("assistant:website", {
  config: {
    ApplicationId: "a1b2c3d4-5678-90ab-cdef-111122223333",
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

Deploy needs the permissions `CreateWebExperience`, `GetWebExperience`, `UpdateWebExperience`, `DeleteWebExperience`, `ListTagsForResource`, `TagResource` and `UntagResource` of `qbusiness`, and `iam:PassRole` for the role.
