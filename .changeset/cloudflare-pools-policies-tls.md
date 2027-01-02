---
"@notation/cloudflare": minor
---

Add 15 Cloudflare resources. `firewall.FirewallZoneAccessRule` is tested against Cloudflare. The others are untested, so plan and deploy refuse to replace them:

- `apiShield.ApiShieldSchema`, `apiShield.ApiShieldTokenConfiguration` and `apiShield.ApiShieldUserLabel`
- `cache.CacheOriginCloudRegion`
- `dns.DNSCustomNameserver` and `dns.DNSNameserverSet`
- `healthchecks.HealthCheck`
- `loadBalancers.LoadBalancerMonitorGroup`, `loadBalancers.LoadBalancerPool` and `loadBalancers.UserLoadBalancerPool`
- `mtlsCertificates.MtlsCertificate`
- `notifications.NotificationPolicy`
- `ssl.SSLHostnameTlsSetting`
- `webAnalytics.WebAnalyticsRule`

`ApiShieldSchema`, `DNSNameserverSet` and `LoadBalancerMonitorGroup` also have a Blood version.
