# AWS WAF

AWS WAF checks the requests to a CloudFront distribution, a load balancer or another AWS resource, and blocks the ones that match your rules. The rules are in a web ACL, and a resource uses at most one web ACL.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`WAFV2WebACL`](#web-acl) | The rules, and what to do with all other requests | Tested |
| [`WAFV2WebACLAssociation`](#protect-a-resource) | The web ACL of a load balancer or another regional resource | Tested |
| [`WAFV2LoggingConfiguration`](#logging) | A log of the requests that a web ACL checks | **Untested** |
| [`WAFV2RuleGroup`](#rule-group) | Rules that several web ACLs can use | **Untested** |
| [`WAFV2PermissionPolicy`](#share-a-rule-group) | The accounts that can use a rule group | **Untested** |
| [`WAFV2IPSet`](#ip-set) | A list of IP address ranges | **Untested** |
| [`WAFV2RegexPatternSet`](#regex-pattern-set) | A list of regular expressions | **Untested** |
| [`WAFV2APIKey`](#api-key) | A key for the CAPTCHA JavaScript API | **Untested** |

> **The resources marked Untested only follow AWS's documentation.** Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them, and change a web ACL or a set in place.

`WAFV2WebACL` and `WAFV2WebACLAssociation` were tested on AWS with a regional web ACL and a load balancer. A web ACL for CloudFront is untested.

AWS WAF is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-wafv2")
```

Import the classes from the path of the service, `@notation/aws/resources/wafv2`.

## Web ACL

This web ACL uses the common rules that AWS maintains, and blocks an IP address after 1,000 requests to `/login` within 5 minutes. It allows all other requests:

```ts [infra/firewall.ts]
import { WAFV2WebACL } from "@notation/aws/resources/wafv2";

const metrics = (MetricName: string) => ({
  MetricName,
  CloudWatchMetricsEnabled: true,
  SampledRequestsEnabled: true,
});

export const firewall = new WAFV2WebACL("firewall", {
  config: {
    Name: "shop",
    Scope: "REGIONAL",
    DefaultAction: { Allow: {} },
    VisibilityConfig: metrics("shop"),
    Rules: [
      {
        Name: "common",
        Priority: 1, // <- AWS WAF starts with the lowest one
        OverrideAction: { None: {} }, // <- keeps the actions of the group
        Statement: {
          ManagedRuleGroupStatement: {
            VendorName: "AWS",
            Name: "AWSManagedRulesCommonRuleSet",
          },
        },
        VisibilityConfig: metrics("common"),
      },
      {
        Name: "logins",
        Priority: 2,
        Action: { Block: {} },
        Statement: {
          RateBasedStatement: {
            Limit: 1000,
            EvaluationWindowSec: 300,
            AggregateKeyType: "IP",
            ScopeDownStatement: {
              ByteMatchStatement: {
                SearchString: "/login",
                PositionalConstraint: "STARTS_WITH",
                FieldToMatch: { UriPath: {} },
                TextTransformations: [{ Priority: 0, Type: "NONE" }],
              },
            },
          },
        },
        VisibilityConfig: metrics("logins"),
      },
    ],
  },
});
```

AWS charges a monthly price for each web ACL and each rule, and a price for the requests.

To try a rule without blocking anyone, set its `Action` to `{ Count: {} }`, or the `OverrideAction` of a rule group to `{ Count: {} }`. AWS WAF then only counts the requests that match.

**A web ACL for a CloudFront distribution needs the scope `"CLOUDFRONT"` and the region `us-east-1`.** Set `AWS_REGION` to `us-east-1` for the deploy. All AWS resources of a stage use the same region, so the web ACL might need its own stage. Set the output `ARN` as the `WebACLId` of the [distribution](./cloudfront.md#distribution).

### What deploy manages

Deploy sends the whole set of rules on each change, so **a rule that isn't in your code is removed**. Nothing else can add rules to the web ACL, except AWS Firewall Manager, which keeps its own rules apart.

These settings have a default of AWS: `CaptchaConfig`, `ChallengeConfig`, `DataProtectionConfig`, `AssociationConfig`, `OnSourceDDoSProtectionConfig` and `AnalyticsConfig`. Deploy leaves them as they are if your code never sets them. If you remove one from your code, AWS WAF goes back to its default.

Deploy treats a member of a rule that only AWS WAF has as a change, because it could weaken the rule. AWS doesn't document whether it adds members that you leave out. If each deploy shows the same member as a change, add it to your code.

Create fails if a web ACL with the name exists in the scope, and deploy never takes it over. AWS WAF refuses to delete a web ACL while a resource uses it. Deploy waits for some minutes, in case the same deploy has just removed the last resource, and then stops with an error.

### Secrets in rules

**State keeps the rules as plain text, and everyone who can read the web ACL sees them.** A text in a rule can be a secret, such as the value of a header that only your CDN knows. Notation therefore refuses a `SearchString` or a `RegexString` for these parts of a request:

- Cookies
- Query arguments and the query string
- The body, also as JSON
- Headers other than the usual ones, such as `Host` and `User-Agent`

Put such a text in a regex pattern set that you make outside Notation, and refer to the set by its ARN. Don't use `WAFV2RegexPatternSet` for it, because state keeps its patterns as plain text too.

```ts
Statement: {
  RegexPatternSetReferenceStatement: {
    ARN: "arn:aws:wafv2:eu-west-2:123456789012:regional/regexpatternset/cdn/...",
    FieldToMatch: { SingleHeader: { Name: "x-origin-verify" } },
    TextTransformations: [{ Priority: 0, Type: "NONE" }],
  },
},
```

If someone adds a text for one of these parts outside Notation, deploy shows it as `[undeclared]` and doesn't store it.

**Don't use a secret for any other part of the request, such as the path.** Notation accepts a text for it and stores it in state as plain text, also if someone added it outside Notation.

A web ACL takes no [credential](../../core/secrets.md) in any parameter, and deploy refuses one before it makes the web ACL.

### Parameters

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. 1 to 128 letters, digits, `-` and `_`. Deploy refuses to change it |
| `Scope` | Required. `"REGIONAL"` or `"CLOUDFRONT"`. Deploy refuses to change it |
| `DefaultAction` | Required. `{ Allow: {} }` or `{ Block: {} }`. `Block` takes a `CustomResponse` |
| `VisibilityConfig` | Required. The name of the metric, and whether AWS WAF keeps metrics and samples of requests |
| `Rules` | Each with a different `Name` and `Priority`. Defaults to none |
| `Description` | 3 to 256 characters |
| `CustomResponseBodies` | Bodies for a `CustomResponse`, by key |
| `TokenDomains` | Up to 10 other domains whose CAPTCHA and challenge tokens count here too |
| `Tags` | Up to 50 tags, as an object. Deploy removes a tag that isn't in your code |

A rule has one `Statement`, which has exactly one kind of statement. A rule group takes `OverrideAction`, and any other statement takes `Action`: `Block`, `Allow`, `Count`, `Captcha` or `Challenge`.

The outputs are `Id` and `ARN`. These parts of AWS WAF are left out:

- Headers that AWS WAF adds to the requests it lets through (`CustomRequestHandling`), because their values can be secrets
- Payments (`MonetizationConfig` and the action `Monetize`). Deploy keeps a configuration that you made elsewhere
- `ApplicationConfig`, and the older members `ExcludedRules`, `LoginPath`, `PayloadType`, `UsernameField` and `PasswordField` of a managed rule group

To refer to a [rule group](#rule-group), an [IP set](#ip-set) or a [regex pattern set](#regex-pattern-set), use the output `ARN` of its resource.

## Protect a resource

This association puts a load balancer behind the web ACL from above:

```ts [infra/firewall.ts]
import { WAFV2WebACLAssociation } from "@notation/aws/resources/wafv2";

new WAFV2WebACLAssociation("shop-firewall", {
  config: {
    ResourceArn:
      "arn:aws:elasticloadbalancing:eu-west-2:123456789012:loadbalancer/app/shop/50dc6c495c0c9188",
    WebACLArn: firewall.outputRef("ARN"),
  },
});
```

It also works for a stage of an API Gateway REST API, an AppSync API, a Cognito user pool, an App Runner service and a Verified Access instance, among others. The web ACL must have the scope `"REGIONAL"` and be in the same region. AWS gives conflicting advice about the scope for Amplify apps. **A CloudFront distribution doesn't use an association.** Set its `WebACLId` instead.

AWS WAF can need several minutes until a new web ACL is ready to use. Deploy tries again for about 7 minutes.

**Destroying the association removes the protection from the resource.** Deploy removes only the web ACL that the association names, and leaves one that someone else has set since then.

Create fails if the resource already has a web ACL, even the same one. Otherwise a later destroy could remove the protection that another team set up. If a deploy stopped while it made the association, check the web ACL in AWS WAF, and remove the resource from it before you deploy again.

Both parameters are required, and deploy refuses to change them. AWS documents only for Envoy proxies that it swaps the web ACL of a resource without a gap. Change the rules of the web ACL in place where you can. To move a resource to another web ACL, remove the association and deploy, then add one for the new web ACL. The resource has no protection in between.

## Logging

This configuration writes the requests that the web ACL from above blocks to a log group:

```ts [infra/firewall.ts]
import { WAFV2LoggingConfiguration } from "@notation/aws/resources/wafv2";

new WAFV2LoggingConfiguration("firewall:logs", {
  config: {
    ResourceArn: firewall.outputRef("ARN"),
    LogDestinationConfigs: [
      // The name must start with aws-waf-logs-, and the ARN has no :* at the end
      "arn:aws:logs:eu-west-2:123456789012:log-group:aws-waf-logs-shop",
    ],
    RedactedFields: [{ SingleHeader: { Name: "authorization" } }],
    LoggingFilter: {
      DefaultBehavior: "DROP",
      Filters: [
        {
          Behavior: "KEEP",
          Requirement: "MEETS_ANY",
          Conditions: [{ ActionCondition: { Action: "BLOCK" } }],
        },
      ],
    },
  },
});
```

**The logs contain the headers and the query string of each request, and these can hold secrets of your users.** Use `RedactedFields` for the ones that the logs must leave out: a `SingleHeader`, the `UriPath`, the `QueryString` or the `Method`. AWS WAF takes no other part. Redacted fields still appear in the samples of requests that AWS WAF keeps.

- Create fails if the web ACL already has a logging configuration, and deploy never takes it over.
- `ResourceArn` can't change. The other settings can.
- Deploy leaves the filter of AWS WAF as it is if your code never sets `LoggingFilter`. If you remove it from your code, the logs keep all requests.
- **Deploy refuses to change or delete a configuration that AWS Firewall Manager has taken over.** Logs for Amazon Security Lake are a separate configuration, which this resource doesn't manage.
- Destroy turns logging off. The logs that were already written stay.

## Rule group

A rule group holds rules that several web ACLs can use. Its rules look the same as those of a web ACL:

```ts [infra/firewall.ts]
import { WAFV2RuleGroup } from "@notation/aws/resources/wafv2";

export const adminRules = new WAFV2RuleGroup("firewall:admin-rules", {
  config: {
    Name: "shop-admin",
    Scope: "REGIONAL",
    Capacity: 50, // <- can't change later
    VisibilityConfig: metrics("shop-admin"),
    Rules: [
      {
        Name: "admin-pages",
        Priority: 1,
        Action: { Block: {} },
        Statement: {
          ByteMatchStatement: {
            SearchString: "/admin",
            PositionalConstraint: "STARTS_WITH",
            FieldToMatch: { UriPath: {} },
            TextTransformations: [{ Priority: 0, Type: "NONE" }],
          },
        },
        VisibilityConfig: metrics("admin-pages"),
      },
    ],
  },
});
```

A rule of a web ACL then refers to the group, and takes an `OverrideAction`:

```ts
{
  Name: "admin",
  Priority: 3,
  OverrideAction: { None: {} },
  Statement: {
    RuleGroupReferenceStatement: { ARN: adminRules.outputRef("ARN") },
  },
  VisibilityConfig: metrics("admin"),
},
```

`Capacity` is how many capacity units the rules can need, up to 5,000. **Choose a value with room for more rules**, because `Capacity`, `Name` and `Scope` can't change.

Each change sends the whole set of rules, so a rule that isn't in your code is removed. A change applies to every web ACL that uses the group. The [limits for secrets](#secrets-in-rules) are those of a web ACL.

A rule group can't refer to another rule group, including a managed one. Notation doesn't check this, so AWS WAF refuses it during the deploy.

AWS WAF refuses to delete a rule group while a web ACL uses it, also one in another account. Deploy waits for some minutes and then stops with an error. Payments (`MonetizationConfig`) are left out, and deploy keeps a configuration that you made elsewhere.

The outputs are `Id`, `ARN` and `LabelNamespace`, which AWS WAF puts before each label that the rules add.

## Share a rule group

This policy lets another account use the rule group in its own web ACLs:

```ts [infra/firewall.ts]
import { WAFV2PermissionPolicy } from "@notation/aws/resources/wafv2";

new WAFV2PermissionPolicy("firewall:share-admin-rules", {
  config: {
    ResourceArn: adminRules.outputRef("ARN"),
    Policy: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "111122223333" },
          Action: [
            "wafv2:CreateWebACL",
            "wafv2:UpdateWebACL",
            "wafv2:PutFirewallManagerRuleGroups",
          ],
        },
      ],
    },
  },
});
```

AWS WAF needs these three actions in each statement. `wafv2:GetRuleGroup` is optional and lets the other account read the rules. Deploy refuses any other action, `Resource`, and `"*"` as the principal. It also refuses `Condition`, because AWS doesn't document one here.

Create fails if the rule group already has a policy, and deploy never takes it over. Each change replaces the whole policy, and `ResourceArn` can't change.

**If you remove an account or destroy the policy, that account can't add the rule group to a web ACL any more.** AWS doesn't document what happens to the web ACLs that already use it.

## IP set

```ts [infra/firewall.ts]
import { WAFV2IPSet } from "@notation/aws/resources/wafv2";

export const office = new WAFV2IPSet("firewall:office", {
  config: {
    Name: "shop-office",
    Scope: "REGIONAL",
    IPAddressVersion: "IPV4",
    Addresses: ["203.0.113.0/24", "198.51.100.7/32"],
  },
});
```

Write each address as a range, such as `/32` for a single IPv4 address. AWS WAF doesn't accept `/0`. An empty list is allowed.

## Regex pattern set

```ts [infra/firewall.ts]
import { WAFV2RegexPatternSet } from "@notation/aws/resources/wafv2";

export const scanners = new WAFV2RegexPatternSet("firewall:scanners", {
  config: {
    Name: "shop-scanners",
    Scope: "REGIONAL",
    RegularExpressionList: [{ RegexString: "^/wp-admin" }],
  },
});
```

**State keeps the patterns as plain text, so don't put a secret in them.** Make a set with a secret outside Notation, as for the [secrets in rules](#secrets-in-rules).

### What both sets have in common

- `Name`, `Scope` and `IPAddressVersion` can't change. `Addresses`, `RegularExpressionList`, `Description` and `Tags` can. Deploy fails if the name already exists.
- Each update sends the whole list, so AWS removes an entry that isn't in your code. A change can take several minutes to apply everywhere.
- The output `ARN` goes in a rule. As for a web ACL, `"CLOUDFRONT"` needs the region `us-east-1`.
- **Remove a set from all rules before you destroy it.** AWS usually refuses to delete a set in use, but says that it can miss a use in rare cases.

## API key

An API key lets the JavaScript of your website show the CAPTCHA puzzles of AWS WAF:

```ts [infra/captcha.ts]
import { WAFV2APIKey } from "@notation/aws/resources/wafv2";

export const captchaKey = new WAFV2APIKey("captcha-key", {
  config: {
    Scope: "REGIONAL",
    TokenDomains: ["shop.example.com"],
  },
});
```

Use the output `APIKey` in your client code. The key is encrypted and made for browsers, so it isn't a secret. Notation stores it in state as plain text.

**AWS WAF can't change a key.** To change the domains, declare another key with another ID, move your client code to it, then remove the old one. AWS WAF can accept a deleted key for up to 24 hours.

A `"REGIONAL"` key works only in its own region. For a `"CLOUDFRONT"` key, set `AWS_REGION` to `us-east-1`. All AWS resources of a stage use the same region, so the key might need its own stage.

Deploy only checks that the key still exists. It can't see whether its domains differ from your code. If a deploy stops while it creates a key, look for an extra key in AWS WAF before you deploy again.

| Parameter | Description |
| :--- | :--- |
| `Scope` | Required. `"REGIONAL"` or `"CLOUDFRONT"`. Can't change |
| `TokenDomains` | Required. 1 to 5 domains, such as `"example.com"`. Can't change |

## AWS permissions

Deploy needs these actions of `wafv2`:

| Resource | Actions |
| :--- | :--- |
| Web ACL | `CreateWebACL`, `GetWebACL`, `UpdateWebACL`, `DeleteWebACL`, `ListTagsForResource`, `TagResource` and `UntagResource` |
| Association | `AssociateWebACL`, `GetWebACLForResource`, `GetWebACL` and `DisassociateWebACL` |
| Logging | `PutLoggingConfiguration`, `GetLoggingConfiguration` and `DeleteLoggingConfiguration` |
| Rule group | `CreateRuleGroup`, `GetRuleGroup`, `UpdateRuleGroup`, `DeleteRuleGroup`, `ListTagsForResource`, `TagResource` and `UntagResource` |
| Permission policy | `PutPermissionPolicy`, `GetPermissionPolicy` and `DeletePermissionPolicy` |
| IP set | `CreateIPSet`, `GetIPSet`, `UpdateIPSet` and `DeleteIPSet` |
| Regex pattern set | `CreateRegexPatternSet`, `GetRegexPatternSet`, `UpdateRegexPatternSet` and `DeleteRegexPatternSet` |
| Both sets | `ListTagsForResource`, `TagResource` and `UntagResource` |
| API key | `CreateAPIKey`, `ListAPIKeys` and `DeleteAPIKey` |

The first logging configuration of an account also needs `iam:CreateServiceLinkedRole`, and logging needs the permissions of the destination, such as `logs:CreateLogDelivery`. An association also needs an action of the service that it protects, such as `elasticloadbalancing:SetWebAcl`, `apigateway:SetWebACL` or `appsync:SetWebACL`. A web ACL with Bedrock guardrails needs `iam:PassRole` on the role.
