# Route 53 Resolver

Route 53 Resolver answers the DNS queries of a VPC. A Resolver rule sends the queries for some domains to other DNS servers, and a query log configuration records the queries. Both take effect in a VPC only once they are associated with it. Notation manages these associations.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                        | Manages                            | Status       |
| :--------------------------------------------------------------------------- | :--------------------------------- | :----------- |
| [`Route53ResolverResolverRuleAssociation`](#resolver-rule-association)       | A VPC that uses a Resolver rule    | **Untested** |
| [`Route53ResolverResolverQueryLogConfigAssociation`](#query-log-association) | A VPC whose DNS queries are logged | **Untested** |

Route 53 Resolver is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-route53resolver")
```

Import the classes from the path of the service, `@notation/aws/resources/route53resolver`.

Notation doesn't manage Resolver rules, endpoints, query log configurations or DNS Firewall rule groups. Create them outside Notation and use their IDs.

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

## Changes and existing associations

No parameter of these resources can change. To use another rule or VPC, declare an association with another ID.

Deploy looks for the rule and the VPC in the list of associations, and refuses an association that already exists. If someone else creates it between this check and the create, deploy might take it over.

## Permissions

| Resource              | Permissions of `route53resolver`                                                                                  |
| :-------------------- | :---------------------------------------------------------------------------------------------------------------- |
| Rule association      | `AssociateResolverRule`, `ListResolverRuleAssociations`, `DisassociateResolverRule`                               |
| Query log association | `AssociateResolverQueryLogConfig`, `ListResolverQueryLogConfigAssociations`, `DisassociateResolverQueryLogConfig` |
