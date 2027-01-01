---
"@notation/cloudflare": minor
---

Add 12 resources for Cloudflare's network services to `@notation/cloudflare/resources`. All of them are **Untested**, so deploy refuses to replace them.

- `addressing`: `AddressingRegionalHostname` and `AddressingServiceBinding`
- `dns`: `DNSInternalView`
- `dnsFirewall`: `DnsFirewallCluster`
- `magicTransit`: `MagicTransitBgpFilterProfile`, `MagicTransitCf1Site` and `MagicTransitTcpProtectionPrefix`
- `secondaryDns`: `SecondaryDnsAcl` and `SecondaryDnsTsig`
- `smartShield`: `SmartShieldSchedule`
- `tunnels`: `TunnelWarpConnector` and `TunnelWarpConnectorHostname`

Deploy never takes over an existing resource. A delete of a cluster, an internal view, a Cloudflare One site or a Mesh node needs approval. A Blood app can declare every one of these resources except `AddressingRegionalHostname`, `DnsFirewallCluster`, `MagicTransitCf1Site` and `SmartShieldSchedule`.
