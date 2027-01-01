---
"@notation/cloudflare": minor
---

Add 11 **Untested** resources to `@notation/cloudflare/resources`. They follow Cloudflare's documentation, and deploy refuses to replace them. `loadBalancers` has `LoadBalancer`, `AccountLoadBalancer`, `LoadBalancerMonitor` and `UserLoadBalancerMonitor`. `firewall` has `FirewallAccountAccessRule`, `FirewallUserAccessRule`, `FirewallUserAgentRule` and `FirewallZoneLockdown`. `pageRules.PageRule`, `pageShield.PageShieldPolicy` and `wafDetections.LeakedCredentialDetection` each manage a rule of a zone. A Blood app can declare all of them except the two load balancers.
