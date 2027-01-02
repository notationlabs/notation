# Route 53 Resolver

Route 53 Resolver answers the DNS queries of a VPC. Its DNS Firewall blocks the queries for some domains, an endpoint connects the DNS of a VPC with another network, and a query log configuration records the queries.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                             | Manages                                                    | Status       |
| :-------------------------------------------------------------------------------- | :--------------------------------------------------------- | :----------- |
| [`Route53ResolverFirewallDomainList`](#domain-list)                               | A list of domains for firewall rules                       | **Untested** |
| [`Route53ResolverFirewallRuleGroup`](#firewall-rule-group)                        | A group of firewall rules                                  | **Untested** |
| [`Route53ResolverFirewallRule`](#firewall-rule)                                   | Which queries a group allows, blocks or reports            | **Untested** |
| [`Route53ResolverFirewallRuleGroupAssociation`](#firewall-rule-group-association) | A VPC that uses a group of firewall rules                  | **Untested** |
| [`Route53ResolverFirewallConfig`](#settings-of-a-vpc)                             | Whether a VPC still has DNS while the firewall fails       | **Untested** |
| [`Route53ResolverResolverConfig`](#settings-of-a-vpc)                             | Whether a VPC has rules for reverse lookups                | **Untested** |
| [`Route53ResolverResolverDnssecConfig`](#settings-of-a-vpc)                       | Whether a VPC checks DNSSEC signatures                     | **Untested** |
| [`Route53ResolverResolverEndpoint`](#resolver-endpoint)                           | An endpoint for DNS queries from or to another network     | **Untested** |
| [`Route53ResolverFirewallRuleGroupPolicy`](#share-with-other-accounts)            | The accounts that a rule group is shared with              | **Untested** |
| [`Route53ResolverResolverRulePolicy`](#share-with-other-accounts)                 | The accounts that a Resolver rule is shared with           | **Untested** |
| [`Route53ResolverResolverQueryLogConfigPolicy`](#share-with-other-accounts)       | The accounts that a query log configuration is shared with | **Untested** |
| [`Route53ResolverResolverRuleAssociation`](#resolver-rule-association)            | A VPC that uses a Resolver rule                            | **Untested** |
| [`Route53ResolverResolverQueryLogConfigAssociation`](#query-log-association)      | A VPC whose DNS queries are logged                         | **Untested** |

Route 53 Resolver is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-route53resolver")
```

Import the classes from the path of the service, `@notation/aws/resources/route53resolver`.

Notation doesn't manage Resolver rules, query log configurations, or the resolvers of an Outpost. Create them outside Notation and use their IDs.

## Block domains

These four resources block two domains, with all of their subdomains, for a VPC:

```ts [infra/dns-firewall.ts]
import {
  Route53ResolverFirewallDomainList,
  Route53ResolverFirewallRule,
  Route53ResolverFirewallRuleGroup,
  Route53ResolverFirewallRuleGroupAssociation,
} from "@notation/aws/resources/route53resolver";

const blocked = new Route53ResolverFirewallDomainList("dns:blocked", {
  config: {
    Name: "blocked",
    Domains: ["bad.example", "*.bad.example"],
  },
});

const group = new Route53ResolverFirewallRuleGroup("dns:firewall", {
  config: { Name: "shop" },
});

new Route53ResolverFirewallRule("dns:block", {
  config: {
    FirewallRuleGroupId: group.outputRef("Id"),
    FirewallDomainListId: blocked.outputRef("Id"),
    Name: "blocked",
    Priority: 10,
    Action: "BLOCK",
    BlockResponse: "NXDOMAIN",
  },
});

new Route53ResolverFirewallRuleGroupAssociation("dns:vpc", {
  config: {
    FirewallRuleGroupId: group.outputRef("Id"),
    VpcId: "vpc-0123456789abcdef0",
    Name: "shop",
    Priority: 200,
  },
});
```

**A wrong rule can cut off a VPC from names that it needs.** Start with the `Action` `"ALERT"`, which only reports the queries, and change it to `"BLOCK"` later. AWS charges for the domains in your lists and for the queries that a firewall checks.

The `Name` of a list and a group can't change, and two can have the same one. Each needs its own ID in your code.

### Domain list

- Write `example.com` for one name, and `*.example.com` for all names below it.
- **Deploy manages all of the domains.** It adds the new ones first, then removes those that aren't in your code. It sends up to 1,000 domains with each call, so for a moment a long list can have only a part of a change.
- Leave out `Domains` to fill the list outside deploy, such as with `ImportFirewallDomains` from a file in S3. Deploy then leaves the domains alone, and destroy asks before it deletes them. If you remove `Domains` from your code, the domains also stay.
- AWS can refuse to delete a list that a rule uses. It doesn't detect every use, so delete the rules first.

### Firewall rule group

Destroy refuses a group that still has rules which this deployment didn't create. AWS can refuse to delete a group that a VPC uses.

### Firewall rule

A rule needs exactly one of these parameters, which can't change later:

| Parameter              | The rule looks for                                                                                                        |
| :--------------------- | :------------------------------------------------------------------------------------------------------------------------ |
| `FirewallDomainListId` | The domains of a list, either yours or one that AWS manages                                                               |
| `DnsThreatProtection`  | `"DGA"`, `"DNS_TUNNELING"` or `"DICTIONARY_DGA"`. Set `ConfidenceThreshold` too                                           |
| `FirewallRuleType`     | One of `FirewallAdvancedContentCategory`, `FirewallAdvancedThreatCategory`, `PartnerThreatProtection` and `AutoAllowlist` |

The last two belong to DNS Firewall Advanced, which AWS charges for separately.

- **`Priority` must be unique in the group.** The lowest number comes first. To swap two rules, give one of them an unused number and deploy, because AWS refuses a number in use.
- `BlockResponse` is needed with `"BLOCK"`. With `"OVERRIDE"`, also set `BlockOverrideDomain`, `BlockOverrideDnsType` and `BlockOverrideTtl`.
- `Qtype` limits the rule to a type of query, such as `"AAAA"` or `"TYPE65"`. It can't change. A group can have several rules for the same list if their `Qtype` differs.
- `FirewallDomainRedirectionAction` can change but can't be removed again.
- Deploy refuses a group that already has a rule for the same list and `Qtype`.
- The output `MatchId` is the ID of the domain list, or the ID that AWS gives to an Advanced rule.

An `AutoAllowlist` rule collects the domains that your VPCs look up, in a list that AWS makes. Its ID is the output `AutoAllowlistFirewallDomainListId`. The rule needs the action `"ALLOW"` and takes no `Qtype`. AWS can need days to collect earlier queries, so deploy doesn't wait for it, and can't change the rule until then. **Destroying the rule also deletes the collected domains and those that you allowed.** Destroy asks before it does.

### Firewall rule group association

- **`Priority` must be unique among the groups of the VPC.** The lowest number comes first.
- **With `MutationProtection: "ENABLED"`, AWS refuses to change or remove the association.** To change it, set `"DISABLED"` in the same deploy, and `"ENABLED"` again in the next one. Set it to `"DISABLED"` and deploy before you destroy the association. Once it is set, it can't be removed from your code.
- Deploy never turns off a protection that someone set outside deploy.
- **If you destroy the association, the VPC is no longer protected.**

## Settings of a VPC

Every VPC has these three settings:

```ts [infra/dns.ts]
import {
  Route53ResolverFirewallConfig,
  Route53ResolverResolverConfig,
  Route53ResolverResolverDnssecConfig,
} from "@notation/aws/resources/route53resolver";

const ResourceId = "vpc-0123456789abcdef0";

new Route53ResolverFirewallConfig("dns:fail-open", {
  config: { ResourceId, FirewallFailOpen: "ENABLED" },
});
new Route53ResolverResolverConfig("dns:reverse", {
  config: { ResourceId, AutodefinedReverseFlag: "DISABLE" },
});
new Route53ResolverResolverDnssecConfig("dns:dnssec", {
  config: { ResourceId, Validation: "ENABLE" },
});
```

| Parameter                | Effect                                                                                                                                                          | Value that counts as not set |
| :----------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------- |
| `FirewallFailOpen`       | `"ENABLED"` lets queries through **without a check** while DNS Firewall doesn't respond. `"DISABLED"` blocks them. It matters only if the VPC uses a rule group | `"DISABLED"`                 |
| `AutodefinedReverseFlag` | `"DISABLE"` removes the rules that Resolver makes for reverse lookups, such as those of private addresses                                                       | `"ENABLE"`                   |
| `Validation`             | `"ENABLE"` makes Resolver check DNSSEC signatures, which can take several minutes to start. Names with a broken signature then stop resolving                   | `"DISABLE"`                  |

Each of them also takes `"USE_LOCAL_RESOURCE_SETTING"`, which matters together with a Route 53 Profile.

**Two deployments can't manage the same setting of a VPC.**

- **Deploy refuses a setting that isn't at the value in the last column**, because someone else has set it, also if it is the value that you want. Change it back in AWS first if nobody needs it. An interrupted deploy can have set it too.
- If someone else changes the setting between this check and the write, deploy overwrites it.
- **Destroy sets that value again.** It leaves the setting alone if it is no longer what the last deploy set.
- `ResourceId` must be the ID of a VPC. The settings of a Route 53 Profile are left out.

## Resolver endpoint

An inbound endpoint lets another network, such as that of an office, look up names of your VPC:

```ts [infra/dns.ts]
import { Route53ResolverResolverEndpoint } from "@notation/aws/resources/route53resolver";

export const inbound = new Route53ResolverResolverEndpoint("dns:inbound", {
  config: {
    Name: "from-office",
    Direction: "INBOUND",
    SecurityGroupIds: ["sg-0123456789abcdef0"],
    IpAddresses: [
      { SubnetId: "subnet-0123456789abcdef0", Ip: "10.0.1.10" },
      { SubnetId: "subnet-0fedcba9876543210", Ip: "10.0.2.10" },
    ],
  },
});
```

**AWS charges for each IP address by the hour, also without queries.** An endpoint needs at least two. Use subnets in different zones.

If you leave out `Ip` or `Ipv6`, AWS chooses an address of the subnet. The output `AttachedIpAddresses` has the addresses, and `Id` is the ID that a Resolver rule refers to. The security groups must allow TCP and UDP on port 53, and port 443 for `"DoH"`. An outbound endpoint needs the port of your DNS servers.

- `Direction`, `SecurityGroupIds`, `OutpostArn` and `PreferredInstanceType` can't change. Declare another endpoint with its own ID, and move your traffic to it.
- **Before you change an address, add the new one to the DNS servers that use the endpoint.** Deploy attaches new addresses first. It removes the old ones only once AWS has attached all the new ones. AWS can refuse the extra addresses if the endpoint is at its limit, which is 6 by default.
- AWS can't change only one address of a pair of `Ip` and `Ipv6`. Move the entry to new addresses first.
- `ResolverEndpointType` can change only between `"IPV4"` and `"DUALSTACK"`. For the change to `"DUALSTACK"`, add an `Ipv6` to the entries, or let AWS choose.
- **To change from `"Do53"` to `"DoH"`, deploy `Protocols: ["Do53", "DoH"]` first.** Move your traffic, and then remove `"Do53"`. Deploy refuses to do both in one step. It compares with the protocols that the endpoint has in AWS, so `plan` can't always show the refusal.
- `TargetNameServerMetricsEnabled` and `Ipv6InternetAccessEnabled` are only for `"OUTBOUND"`, and `Dns64Enabled` is only for `"INBOUND"`.
- `Name`, `Protocols`, `ResolverEndpointType` and the settings that end in `Enabled` can change but can't be removed again. An update keeps the value of a setting that your code never had.
- **If you destroy the endpoint, its queries stop, and you can lose addresses that AWS chose.** Destroy asks first. Delete the Resolver rules that use an outbound endpoint before it.

## Share with other accounts

These policies share a firewall rule group, a Resolver rule or a query log configuration:

```ts [infra/dns-firewall.ts]
import { Route53ResolverFirewallRuleGroupPolicy } from "@notation/aws/resources/route53resolver";

new Route53ResolverFirewallRuleGroupPolicy("dns:firewall-share", {
  config: {
    Arn: group.outputRef("Arn"),
    FirewallRuleGroupPolicy: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "123456789012" },
          Action: [
            "route53resolver:GetFirewallRuleGroup",
            "route53resolver:ListFirewallRuleGroups",
          ],
          Resource: group.outputRef("Arn"),
        },
      ],
    },
  },
});
```

`Route53ResolverResolverRulePolicy` has the policy in `ResolverRulePolicy`, and `Route53ResolverResolverQueryLogConfigPolicy` has it in `ResolverQueryLogConfigPolicy`. For both, `Arn` is the ARN of the rule or the configuration that you created outside Notation.

- **Deploy and destroy can't end the sharing, because AWS has no call that deletes the policy.** Destroy fails while the policy exists. Stop the sharing in AWS, or delete what is shared there, and then destroy again. A rule group in the same deployment also stays until then.
- Deploy refuses a resource that already has a policy. If someone else writes one between this check and the create, deploy overwrites it. Each update replaces the whole policy.
- AWS documents the `Arn` of a query log configuration policy in two ways. Notation sends the ARN of the configuration.

## Resolver rule association

This makes a VPC use a rule that forwards queries to the DNS servers of an office:

```ts [infra/dns.ts]
import { Route53ResolverResolverRuleAssociation } from "@notation/aws/resources/route53resolver";

export const office = new Route53ResolverResolverRuleAssociation("dns:office", {
  config: {
    ResolverRuleId: "rslvr-rr-0123456789abcdef0",
    VPCId: "vpc-0123456789abcdef0",
    Name: "office",
  },
});
```

**If you destroy the association, the VPC no longer uses the rule.** Names that only the other DNS servers know then stop resolving.

## Query log association

```ts [infra/dns.ts]
import { Route53ResolverResolverQueryLogConfigAssociation } from "@notation/aws/resources/route53resolver";

export const queryLogs = new Route53ResolverResolverQueryLogConfigAssociation(
  "dns:query-logs",
  {
    config: {
      ResolverQueryLogConfigId: "rqlc-0123456789abcdef",
      ResourceId: "vpc-0123456789abcdef0",
    },
  },
);
```

`ResourceId` is the ID of the VPC, which must be in the same region as the configuration. Destroying the association stops the logging. The logs that AWS has already written stay.

### Changes and existing associations

No parameter of a rule association or a query log association can change. To use another rule or VPC, declare an association with another ID.

Deploy looks for the rule and the VPC in the list of associations, and refuses an association that already exists. If someone else creates it between this check and the create, deploy might take it over.

## Permissions

| Resource               | Permissions of `route53resolver`                                                                                                                                                                                                               |
| :--------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain list            | `CreateFirewallDomainList`, `GetFirewallDomainList`, `ListFirewallDomainLists`, `ListFirewallDomains`, `UpdateFirewallDomains`, `DeleteFirewallDomainList`                                                                                     |
| Rule group             | `CreateFirewallRuleGroup`, `GetFirewallRuleGroup`, `ListFirewallRuleGroups`, `ListFirewallRules`, `DeleteFirewallRuleGroup`                                                                                                                    |
| Firewall rule          | `CreateFirewallRule`, `ListFirewallRules`, `UpdateFirewallRule`, `DeleteFirewallRule`                                                                                                                                                          |
| Rule group association | `AssociateFirewallRuleGroup`, `GetFirewallRuleGroupAssociation`, `ListFirewallRuleGroupAssociations`, `UpdateFirewallRuleGroupAssociation`, `DisassociateFirewallRuleGroup`                                                                    |
| Settings of a VPC      | `GetFirewallConfig`, `UpdateFirewallConfig`, `GetResolverConfig`, `UpdateResolverConfig`, `GetResolverDnssecConfig`, `UpdateResolverDnssecConfig`                                                                                              |
| Resolver endpoint      | `CreateResolverEndpoint`, `GetResolverEndpoint`, `ListResolverEndpoints`, `UpdateResolverEndpoint`, `DeleteResolverEndpoint`, `ListResolverEndpointIpAddresses`, `AssociateResolverEndpointIpAddress`, `DisassociateResolverEndpointIpAddress` |
| Policies               | `GetFirewallRuleGroupPolicy`, `PutFirewallRuleGroupPolicy`, `GetResolverRulePolicy`, `PutResolverRulePolicy`, `GetResolverQueryLogConfigPolicy`, `PutResolverQueryLogConfigPolicy`                                                             |
| Rule association       | `AssociateResolverRule`, `ListResolverRuleAssociations`, `DisassociateResolverRule`                                                                                                                                                            |
| Query log association  | `AssociateResolverQueryLogConfig`, `ListResolverQueryLogConfigAssociations`, `DisassociateResolverQueryLogConfig`                                                                                                                              |

Domain lists, rule groups, their associations and endpoints also need `ListTagsForResource`, `TagResource` and `UntagResource`. AWS can need permissions of other services too, such as those of EC2 for the network interfaces of an endpoint.
