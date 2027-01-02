# AWS Network Security Manager

AWS Network Security Manager applies firewall settings to many accounts and resources. A rule holds one firewall setting, a template groups rules, and a scope selects the accounts and resources to protect. A deployment then applies policies to a scope.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                  | Manages                                        | Status       |
| :----------------------------------------------------- | :--------------------------------------------- | :----------- |
| [`NetworkSecurityManagerRule`](#rule-and-template)     | One inspection rule or firewall setting        | **Untested** |
| [`NetworkSecurityManagerTemplate`](#rule-and-template) | A group of rules for the same type of firewall | **Untested** |
| [`NetworkSecurityManagerScope`](#scope)                | The accounts and resources to protect          | **Untested** |
| [`NetworkSecurityManagerDeployment`](#deployment)      | The policies that apply to a scope             | **Untested** |

Network Security Manager is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-network-security-manager")
```

Import the classes from the path of the service, `@notation/aws/resources/network-security-manager`.

Notation has no resource for policies. Create them outside Notation and pass their ARNs.

## What the resources have in common

- **`IsPublished` is required.** With `true`, deploy publishes the resource. With `false`, AWS saves a draft, and a version that was published before stays in use. Deploy doesn't notice if someone publishes or changes this in AWS.
- **You can't change names, types or `FirewallType`.**
- **Deploy refuses to remove a description after you set it**, because AWS doesn't document how. Set another text instead.
- **`Tags` is an object**, such as `{ team: "security" }`. Deploy removes a tag that isn't in your code.
- AWS refuses to delete a published resource while another published resource uses it.

## Rule and template

This rule blocks requests that match a managed list of known attacks, and the template groups it for a policy:

```ts [infra/firewall.ts]
import {
  NetworkSecurityManagerRule,
  NetworkSecurityManagerTemplate,
} from "@notation/aws/resources/network-security-manager";
import { knownAttacks } from "./known-attacks";

export const attacks = new NetworkSecurityManagerRule("firewall:attacks", {
  config: {
    RuleName: "known-attacks",
    FirewallType: "WAF",
    RuleType: "INSPECTION",
    Configuration: knownAttacks,
    IsPublished: true,
  },
});

export const baseline = new NetworkSecurityManagerTemplate(
  "firewall:baseline",
  {
    config: {
      TemplateName: "baseline",
      FirewallType: "WAF",
      AssociatedRuleList: [{ ruleIdentifier: attacks.outputRef("RuleArn") }],
      IsPublished: true,
    },
  },
);
```

`Configuration` is the JSON that AWS documents for the type of rule. For `WAF`, an `"INSPECTION"` rule has a rule group, and a `"CONFIGURATION"` rule has one setting of a web ACL. For `IGW_FIREWALL`, they have a firewall policy and the logging settings. Notation doesn't check its shape. If AWS returns it in another form, each deploy plans an update.

**Don't put a secret in `Configuration`, such as the value of a header that the rule looks for.** Notation saves it in the state as plain text.

A template has 1 to 50 rules. Deploy doesn't notice if someone changes `AssociatedRuleList` in AWS.

## Scope

This scope selects every Application Load Balancer with the tag `stage: live`, in every account of the organization:

```ts [infra/firewall.ts]
import { NetworkSecurityManagerScope } from "@notation/aws/resources/network-security-manager";

export const live = new NetworkSecurityManagerScope("firewall:live", {
  config: {
    ScopeName: "live",
    ScopeConfiguration: {
      accountFilter: { includeAll: {} },
      resourceScopes: {
        "AWS::ElasticLoadBalancingV2::LoadBalancer::application": {
          include: { expression: { criteria: { tags: { stage: "live" } } } },
        },
      },
    },
    IsPublished: true,
  },
});
```

Leave out `accountFilter` if you manage a single account. You can change its values, but AWS refuses to add or remove the filter later. It also refuses a change between CloudFront and regional resources.

`SpecializedScopeType` makes a scope of subnets for a policy. A deployment can't use such a scope.

## Deployment

```ts [infra/firewall.ts]
import { NetworkSecurityManagerDeployment } from "@notation/aws/resources/network-security-manager";

export const protection = new NetworkSecurityManagerDeployment(
  "firewall:protection",
  {
    config: {
      DeploymentName: "live",
      DeploymentConfiguration: { enableCrossAccountVisibility: true },
      AssociatedPolicyList: [
        {
          policyIdentifier:
            "arn:aws:network-security-manager:eu-west-1:123456789012:policy/example",
        },
      ],
      AssociatedScopeList: [{ scopeIdentifier: live.outputRef("ScopeArn") }],
      IsPublished: true,
    },
  },
);
```

A deployment has one scope and one or two policies. Deploy doesn't notice if someone changes them in AWS.

**AWS applies the policies after the deploy has finished.** Check the synchronization in AWS to see what is protected. AWS also creates an AWS Config recorder in each account of the scope.

**Destroying a deployment removes the firewalls that it created**, so the resources lose that protection.

## Permissions

Deploy needs the `Create`, `Get`, `Update` and `Delete` actions of each class that you use, such as `network-security-manager:CreateRule`. For tags it needs `TagResource`, `UntagResource` and `ListTagsForResource`. For an `IGW_FIREWALL` rule, AWS tests the rule with your credentials, which needs `network-firewall:CreateFirewallPolicyV2` and `network-firewall:TagResource`, or the logging permissions of Network Firewall.
