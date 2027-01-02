---
"@notation/aws": minor
---

Add 11 more Route 53 Resolver classes to `@notation/aws/resources/route53resolver`:

- DNS Firewall: `Route53ResolverFirewallDomainList`, `Route53ResolverFirewallRuleGroup`, `Route53ResolverFirewallRule` and `Route53ResolverFirewallRuleGroupAssociation`
- Settings of a VPC: `Route53ResolverFirewallConfig`, `Route53ResolverResolverConfig` and `Route53ResolverResolverDnssecConfig`
- Endpoints: `Route53ResolverResolverEndpoint`
- Sharing with other accounts: `Route53ResolverFirewallRuleGroupPolicy`, `Route53ResolverResolverRulePolicy` and `Route53ResolverResolverQueryLogConfigPolicy`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.

AWS has no call that deletes a sharing policy, so destroy fails until you stop the sharing in AWS. Deploy refuses a VPC setting that someone else has already changed.
