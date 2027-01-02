# AWS Network Firewall

Network Firewall filters the traffic of a VPC. A firewall policy says how a firewall treats the traffic, and refers to groups of rules.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                        | Manages                                                               | Status       |
| :--------------------------------------------------------------------------- | :-------------------------------------------------------------------- | :----------- |
| [`NetworkFirewallFirewall`](#firewall)                                       | A firewall with an endpoint in each zone                              | **Untested** |
| [`NetworkFirewallRuleGroup`](#rule-group)                                    | Rules that policies refer to                                          | **Untested** |
| [`NetworkFirewallLoggingConfiguration`](#logging)                            | Where a firewall writes its logs                                      | **Untested** |
| [`NetworkFirewallResourcePolicy`](#share-with-other-accounts)                | The accounts that a firewall, a policy or a rule group is shared with | **Untested** |
| [`NetworkFirewallFirewallPolicy`](#firewall-policy)                          | The rules and default actions of firewalls                            | **Untested** |
| [`NetworkFirewallFirewallPolicyV2`](#next-generation-policy)                 | A Next Generation policy, with a firewall and an IPS engine           | **Untested** |
| [`NetworkFirewallTLSInspectionConfiguration`](#tls-inspection-configuration) | Which TLS traffic a firewall decrypts                                 | **Untested** |
| [`NetworkFirewallContainerAssociation`](#container-association)              | ECS or EKS containers that rules can refer to                         | **Untested** |
| [`NetworkFirewallVpcEndpointAssociation`](#vpc-endpoint-association)         | An extra endpoint of a firewall                                       | **Untested** |

AWS Network Firewall is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-network-firewall")
```

Import the classes from the path of the service, `@notation/aws/resources/network-firewall`.

A policy refers to rule groups by ARN, and a firewall refers to a policy by ARN. These rules apply to firewalls, rule groups, policies, TLS inspection configurations and container associations:

- **Deploy looks for the name before it creates a resource, and refuses one that exists.** If someone else creates it between the two calls, deploy might take it over, because AWS doesn't document what a create with a taken name does.
- **Names are fixed.** Deploy refuses to change one.
- **Most optional settings can't be removed.** AWS doesn't document how an update removes them, so deploy refuses it. Set another value instead. `Tags` can always be removed, except for a container association.
- **Don't put a secret in a rule.** Notation saves the whole policy or rule group in its state as plain text.
- **Leave out `EncryptionConfiguration` to use the key that AWS owns.** For your own KMS key, set `Type: "CUSTOMER_KMS"` and `KeyId`.
- **Detach a resource before you delete it.** AWS can refuse to delete a policy that a firewall uses, or a configuration that a policy uses. Deploy waits until AWS has deleted it.

## Firewall

This firewall has endpoints in two zones of a VPC, and uses the [policy](#firewall-policy) below:

```ts [infra/firewall.ts]
import { NetworkFirewallFirewall } from "@notation/aws/resources/network-firewall";

export const firewall = new NetworkFirewallFirewall("firewall", {
  config: {
    FirewallName: "shop",
    FirewallPolicyArn: policy.outputRef("FirewallPolicyArn"),
    VpcId: "vpc-0123456789abcdef0",
    SubnetMappings: [
      { SubnetId: "subnet-0123456789abcdef0" },
      { SubnetId: "subnet-0fedcba9876543210" },
    ],
    DeleteProtection: true,
    SubnetChangeProtection: true,
    FirewallPolicyChangeProtection: true,
  },
});
```

**AWS charges for each endpoint by the hour, also without traffic.** Use one subnet in each zone, and put nothing else in it.

The firewall checks only the traffic that your routes send to it. The output `EndpointIds` has the ID of the endpoint in each zone, such as `vpce-...`, for the route tables. Deploy waits until the firewall is ready.

For a firewall that is attached to a transit gateway, set `TransitGatewayId` and `AvailabilityZoneMappings` in place of `VpcId` and `SubnetMappings`. The output `TransitGatewayAttachmentId` is the attachment. If another account owns the gateway, deploy waits until that account accepts the attachment, for up to half an hour. Deploy again if it takes longer.

### Protections

AWS refuses to delete a firewall, or to change its subnets or policy, while the protection for it is on. Its documentation disagrees about the defaults, so the three protections are required here. A firewall of a transit gateway also takes `AvailabilityZoneChangeProtection`.

To change something that is protected, set its protection to `false` in the same deploy, and back to `true` in the next one. To destroy a firewall, first deploy it with `DeleteProtection: false`.

### Changes

`FirewallName`, `VpcId` and `TransitGatewayId` can't change, and neither can the `IPAddressType` of a subnet that the firewall uses. Deploy makes the other changes one after another, and waits for the firewall after each one.

- **Move your routes before you remove a subnet or a zone.** Its endpoint disappears, and traffic that is still routed to it is lost. Deploy adds the new endpoints first. AWS can refuse a second subnet in the same zone, and then you have to remove the old one in an earlier deploy.
- **Destroy deletes the endpoints, so move your routes first here too.** Destroy refuses a firewall that still has [endpoint associations](#vpc-endpoint-association). AWS also refuses one that still writes [logs](#logging).
- **Check `EnabledAnalysisTypes` in AWS after you remove a type from the list.** AWS doesn't document whether an update removes it. If it stays, deploy stops with an error.

| Parameter                                                                          | Description                                                             |
| :--------------------------------------------------------------------------------- | :---------------------------------------------------------------------- |
| `FirewallName`, `FirewallPolicyArn`                                                | Required. The policy can be of either kind                              |
| `VpcId` and `SubnetMappings`, or `TransitGatewayId` and `AvailabilityZoneMappings` | Required. A zone has its ID, such as `{ AvailabilityZone: "euw1-az1" }` |
| `DeleteProtection`, `SubnetChangeProtection`, `FirewallPolicyChangeProtection`     | Required                                                                |
| `AvailabilityZoneChangeProtection`                                                 | Only for a transit gateway                                              |
| `EnabledAnalysisTypes`                                                             | `"TLS_SNI"` and `"HTTP_HOST"`, for traffic reports                      |
| `Description`, `EncryptionConfiguration`, `Tags`                                   | As for the other resources                                              |

Proxies and firewalls for an internet gateway are left out.

## Rule group

This rule group lets the VPC reach only the domains of `example.com`:

```ts [infra/firewall.ts]
import { NetworkFirewallRuleGroup } from "@notation/aws/resources/network-firewall";

export const domains = new NetworkFirewallRuleGroup("firewall:domains", {
  config: {
    RuleGroupName: "shop-domains",
    Type: "STATEFUL",
    Capacity: 100, // <- can't change later
    RuleGroup: {
      RulesSource: {
        RulesSourceList: {
          Targets: [".example.com"],
          TargetTypes: ["TLS_SNI", "HTTP_HOST"],
          GeneratedRulesType: "ALLOWLIST",
        },
      },
    },
  },
});
```

Use the output `RuleGroupArn` in a policy. The `Type` decides which parameter has the rules:

| `Type`                            | Rules                                                                     | For                      |
| :-------------------------------- | :------------------------------------------------------------------------ | :----------------------- |
| `"STATEFUL"`, `"STATEFUL_DOMAIN"` | `RuleGroup`, with a `RulesString`, a `RulesSourceList` or `StatefulRules` | A firewall policy        |
| `"STATELESS"`                     | `RuleGroup`, with `StatelessRulesAndCustomActions`                        | A firewall policy        |
| `"FIREWALL"`                      | `FirewallRuleGroup`                                                       | A Next Generation policy |
| `"IPS"`                           | `IpsRuleGroup`, with a `RulesString`                                      | A Next Generation policy |

- **Choose a `Capacity` with room for more rules.** `Capacity`, `RuleGroupName`, `Type` and the `RuleOrder` in `StatefulRuleOptions` can't change.
- **A change replaces all the rules, and applies to every policy that uses the group.**
- Deploy compares only the members that your code sets, because AWS doesn't document which defaults it fills in. A rule that someone adds to a list of your code is a difference, and deploy removes it.
- `RuleVariables`, `ReferenceSets`, `EncryptionConfiguration`, `SourceMetadata` and `SummaryConfiguration` can't be removed again, nor can the entries of the first two.
- **A rule group takes no [credential](../../core/secrets.md).** State keeps the rules as plain text, and everyone who can read the rule group sees them.

Rules as one flat `Rules` text are left out. Use `RulesString` in place of them.

## Logging

This configuration writes alerts to a bucket, and flows to a log group:

```ts [infra/firewall.ts]
import { NetworkFirewallLoggingConfiguration } from "@notation/aws/resources/network-firewall";

new NetworkFirewallLoggingConfiguration("firewall:logs", {
  config: {
    FirewallArn: firewall.outputRef("FirewallArn"),
    LogDestinationConfigs: [
      {
        LogType: "ALERT",
        LogDestinationType: "S3",
        LogDestination: { bucketName: "shop-firewall-logs", prefix: "alerts" },
      },
      {
        LogType: "FLOW",
        LogDestinationType: "CloudWatchLogs",
        LogDestination: { logGroup: "/shop/firewall" },
      },
    ],
  },
});
```

The third destination is `"KinesisDataFirehose"`, with a `deliveryStream`. `LogType` can also be `"TLS"`.

- Create fails if the firewall already writes logs, and deploy never takes them over.
- The list is the whole list of the firewall, so **deploy removes a destination that isn't in your code**.
- AWS accepts one change of a destination in each call. While deploy changes its type, the firewall doesn't write that log.
- `EnableMonitoringDashboard` turns a dashboard in the AWS console on or off. Set it to `false` to turn it off, because deploy refuses to remove it once it is `true`.
- Destroy turns all logs off. The logs that were already written stay.

## Share with other accounts

This policy lets another account use the firewall policy `shop` for its own firewalls:

```ts [infra/firewall.ts]
import { NetworkFirewallResourcePolicy } from "@notation/aws/resources/network-firewall";

const policyArn =
  "arn:aws:network-firewall:eu-west-1:123456789012:firewall-policy/shop";

new NetworkFirewallResourcePolicy("firewall:share-policy", {
  config: {
    ResourceArn: policyArn,
    Policy: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "111122223333" },
          Action: [
            "network-firewall:CreateFirewall",
            "network-firewall:UpdateFirewall",
            "network-firewall:AssociateFirewallPolicy",
            "network-firewall:ListFirewallPolicies",
          ],
          Resource: policyArn,
        },
      ],
    },
  },
});
```

`ResourceArn` is a firewall, a firewall policy or a rule group. AWS expects particular actions for each of them, which are in the [API reference of `PutResourcePolicy`](https://docs.aws.amazon.com/network-firewall/latest/APIReference/API_PutResourcePolicy.html).

Create fails if the resource already has a policy, and deploy never takes it over. Each change replaces the whole policy, and `ResourceArn` can't change.

**Destroy ends the share.** If you share again, the other account has to accept it again in AWS Resource Access Manager.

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
      { ResourceArn: domains.outputRef("RuleGroupArn") },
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

This association gives another VPC an endpoint of a firewall. The firewall must cover the Availability Zone of the subnet:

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

A firewall needs `CreateFirewall`, `DescribeFirewall`, `DeleteFirewall`, `TagResource` and `UntagResource`. Each change has its own permission:

| Change         | Permissions                                                                                                                                        |
| :------------- | :------------------------------------------------------------------------------------------------------------------------------------------------- |
| Policy         | `AssociateFirewallPolicy`                                                                                                                          |
| Subnets        | `AssociateSubnets`, `DisassociateSubnets`                                                                                                          |
| Zones          | `AssociateAvailabilityZones`, `DisassociateAvailabilityZones`                                                                                      |
| Protections    | `UpdateFirewallDeleteProtection`, `UpdateSubnetChangeProtection`, `UpdateFirewallPolicyChangeProtection`, `UpdateAvailabilityZoneChangeProtection` |
| Other settings | `UpdateFirewallDescription`, `UpdateFirewallEncryptionConfiguration`, `UpdateFirewallAnalysisSettings`                                             |

The first firewall of an account also needs `iam:CreateServiceLinkedRole`.

Logging needs `DescribeLoggingConfiguration` and `UpdateLoggingConfiguration`, and the permissions of the destinations, such as `logs:CreateLogDelivery`. A resource policy needs `PutResourcePolicy`, `DescribeResourcePolicy` and `DeleteResourcePolicy`.

Each of the other resources needs the `network-firewall` permissions to create, describe, update, delete and list it, such as `CreateFirewallPolicy`, `DescribeFirewallPolicy`, `UpdateFirewallPolicy`, `DeleteFirewallPolicy` and `ListFirewallPolicies`. All of them need `TagResource`, and all except the container association need `UntagResource`. A policy can also need `ListRuleGroups` and `ListTLSInspectionConfigurations`.
