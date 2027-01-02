# AWS Network Firewall

Network Firewall filters the traffic of a VPC. A firewall policy says how a firewall treats the traffic, and refers to groups of rules.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                        | Manages                                                     | Status       |
| :--------------------------------------------------------------------------- | :---------------------------------------------------------- | :----------- |
| [`NetworkFirewallFirewallPolicy`](#firewall-policy)                          | The rules and default actions of firewalls                  | **Untested** |
| [`NetworkFirewallFirewallPolicyV2`](#next-generation-policy)                 | A Next Generation policy, with a firewall and an IPS engine | **Untested** |
| [`NetworkFirewallTLSInspectionConfiguration`](#tls-inspection-configuration) | Which TLS traffic a firewall decrypts                       | **Untested** |
| [`NetworkFirewallContainerAssociation`](#container-association)              | ECS or EKS containers that rules can refer to               | **Untested** |
| [`NetworkFirewallVpcEndpointAssociation`](#vpc-endpoint-association)         | An extra endpoint of a firewall                             | **Untested** |

AWS Network Firewall is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-network-firewall")
```

Import the classes from the path of the service, `@notation/aws/resources/network-firewall`.

Notation doesn't manage firewalls or rule groups. Create them outside Notation. Use the ARN of a rule group in your policy, and the ARN of the policy in the firewall. These rules apply to the policies, the TLS inspection configuration and the container association:

- **Deploy looks for the name before it creates a resource, and refuses one that exists.** If someone else creates it between the two calls, deploy might take it over, because AWS doesn't document what a create with a taken name does.
- **Names are fixed.** Deploy refuses to change one.
- **Most optional settings can't be removed.** AWS doesn't document how an update removes them, so deploy refuses it. Set another value instead. `Tags` can always be removed, except for a container association.
- **Don't put a secret in a rule.** Notation saves the whole policy in its state as plain text.
- **Leave out `EncryptionConfiguration` to use the key that AWS owns.** For your own KMS key, set `Type: "CUSTOMER_KMS"` and `KeyId`.
- **Detach a resource before you delete it.** AWS can refuse to delete a policy that a firewall uses, or a configuration that a policy uses. Deploy waits until AWS has deleted it.

## Firewall policy

This policy sends all traffic to the stateful rules:

```ts [infra/firewall.ts]
import { NetworkFirewallFirewallPolicy } from "@notation/aws/resources/network-firewall";

export const policy = new NetworkFirewallFirewallPolicy("firewall:policy", {
  config: {
    FirewallPolicyName: "shop",
    StatelessDefaultActions: ["aws:forward_to_sfe"],
    StatelessFragmentDefaultActions: ["aws:forward_to_sfe"],
    StatefulRuleGroupReferences: [
      {
        ResourceArn:
          "arn:aws:network-firewall:eu-west-1:123456789012:stateful-rulegroup/shop",
      },
    ],
  },
});
```

The output `FirewallPolicyArn` is for the firewall. Every setting except the name can change, with two limits of AWS:

- **Decide on TLS inspection before you create the policy.** `TLSInspectionConfigurationArn` can be exchanged for another, but can't be added or removed later.
- `StatefulEngineOptions.RuleOrder` can't change once the policy has a stateful rule group.

## Next Generation policy

```ts [infra/firewall.ts]
import { NetworkFirewallFirewallPolicyV2 } from "@notation/aws/resources/network-firewall";

export const nextPolicy = new NetworkFirewallFirewallPolicyV2(
  "firewall:next-policy",
  {
    config: {
      FirewallPolicyV2Name: "shop-next",
      PolicyMode: "MONITOR",
      FirewallDefaultAction: "DROP",
      FirewallRuleGroupEntries: [
        {
          Priority: 1,
          InlineRuleGroup: {
            RulesSource: {
              RulesSourceList: {
                Targets: [".example.com"],
                TargetTypes: ["TLS_SNI"],
                GeneratedRulesType: "ALLOWLIST",
              },
            },
          },
        },
      ],
    },
  },
);
```

`PolicyMode: "MONITOR"` only reports what the engines decide, and `"ENFORCE"` applies it. An entry has either an `InlineRuleGroup` or the `ResourceArn` of a rule group, which must be active. `IpsRuleGroupEntries` takes the groups of the IPS engine.

**Check the policy in AWS after a deploy.** AWS can find a configuration error later, and deploy doesn't report it. A change also reaches the endpoints of a firewall at different times.

## TLS inspection configuration

```ts [infra/firewall.ts]
import { NetworkFirewallTLSInspectionConfiguration } from "@notation/aws/resources/network-firewall";

export const tls = new NetworkFirewallTLSInspectionConfiguration(
  "firewall:tls",
  {
    config: {
      TLSInspectionConfigurationName: "shop",
      ServerCertificateConfigurations: [
        {
          ServerCertificates: [
            {
              ResourceArn:
                "arn:aws:acm:eu-west-1:123456789012:certificate/12345678-1234-1234-1234-123456789012",
            },
          ],
          Scopes: [
            {
              Destinations: [{ AddressDefinition: "10.0.0.0/16" }],
              DestinationPorts: [{ FromPort: 443, ToPort: 443 }],
              Protocols: [6],
            },
          ],
        },
      ],
    },
  },
);
```

Pass the output `TLSInspectionConfigurationArn` to a policy. `ServerCertificates` are for inbound traffic, and `CertificateAuthorityArn` is for outbound traffic. **A change applies to every policy that uses the configuration.**

## Container association

```ts [infra/firewall.ts]
import { NetworkFirewallContainerAssociation } from "@notation/aws/resources/network-firewall";

export const containers = new NetworkFirewallContainerAssociation(
  "firewall:containers",
  {
    config: {
      ContainerAssociationName: "shop",
      Type: "ECS",
      ContainerMonitoringConfigurations: [
        { ClusterArn: "arn:aws:ecs:eu-west-1:123456789012:cluster/shop" },
      ],
    },
  },
);
```

Without `AttributeFilters` or `AttributeFilterGroups`, AWS tracks all containers of the cluster. `Type` can't change.

`Tags` is a list here, such as `[{ Key: "team", Value: "network" }]`. **Check the tags in AWS after you remove one from the list.** AWS doesn't document whether an update removes it. If each deploy plans the same change, AWS kept the tag. Once you have set `Tags`, you can't remove the whole setting.

## VPC endpoint association

Notation doesn't manage the firewall, so create it outside Notation and use its ARN. It must cover the Availability Zone of the subnet:

```ts [infra/firewall.ts]
import { NetworkFirewallVpcEndpointAssociation } from "@notation/aws/resources/network-firewall";

export const shop = new NetworkFirewallVpcEndpointAssociation("firewall:shop", {
  config: {
    FirewallArn:
      "arn:aws:network-firewall:eu-west-1:123456789012:firewall/central",
    VpcId: "vpc-0123456789abcdef0",
    SubnetMapping: { SubnetId: "subnet-0123456789abcdef0" },
    Description: "Shop VPC",
  },
});
```

**Deploy doesn't wait until the endpoint is ready, and doesn't report an endpoint that fails.** Check in AWS that its status is `READY` before you route traffic to it.

**Remove the routes to the endpoint before you delete the association.** Deploy waits until AWS has deleted it.

Only `Tags` can change. Deploy removes a tag that isn't in your code.

The parameters are:

| Parameter              | Description                                                                                        |
| :--------------------- | :------------------------------------------------------------------------------------------------- |
| `FirewallArn`, `VpcId` | Required                                                                                           |
| `SubnetMapping`        | Required. `SubnetId`, and optionally `IPAddressType`, which is `"IPV4"`, `"IPV6"` or `"DUALSTACK"` |
| `Description`          | Up to 512 characters                                                                               |
| `Tags`                 | An object, such as `{ team: "network" }`                                                           |

## Permissions

For a VPC endpoint association, deploy needs the permissions `CreateVpcEndpointAssociation`, `DescribeVpcEndpointAssociation`, `DeleteVpcEndpointAssociation`, `TagResource` and `UntagResource` of `network-firewall`. Some requests also need `ListFirewalls`.

Each of the other resources needs the `network-firewall` permissions to create, describe, update, delete and list it, such as `CreateFirewallPolicy`, `DescribeFirewallPolicy`, `UpdateFirewallPolicy`, `DeleteFirewallPolicy` and `ListFirewallPolicies`. All of them need `TagResource`, and all except the container association need `UntagResource`. A policy can also need `ListRuleGroups` and `ListTLSInspectionConfigurations`.
