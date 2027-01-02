---
"@notation/aws": minor
---

Add `ElasticLoadBalancingV2LoadBalancer`, `ElasticLoadBalancingV2ListenerRule` and `ElasticLoadBalancingV2ListenerCertificate`, which are untested. Target groups and listeners now take `Attributes`, such as the deregistration delay and stickiness. Listeners and rules can sign users in with OpenID Connect, with the client secret as a credential in `OidcClientSecret`. None of them has a Blood version.
