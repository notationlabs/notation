---
"@notation/aws": minor
---

Add 12 AWS resources. All are Untested, so plan and deploy refuse to replace them, and none has a Blood version.

- Classic Load Balancing: `ElasticLoadBalancingLoadBalancer`, `ElasticLoadBalancingListener`, `ElasticLoadBalancingBackendServerPolicies` and `ElasticLoadBalancingInstanceRegistration`
- Elastic Load Balancing: `ElasticLoadBalancingV2TargetRegistration`, `ElasticLoadBalancingV2TrustStore` and `ElasticLoadBalancingV2TrustStoreRevocation`
- AWS Cloud Map: `CloudMapHttpNamespace`, `CloudMapPrivateDnsNamespace`, `CloudMapPublicDnsNamespace`, `CloudMapService` and `CloudMapInstance`

Deploy waits until a removed instance or target has finished its requests, which can take up to an hour. Destroying a DNS namespace of Cloud Map also deletes its hosted zone in Route 53. The attributes of Cloud Map services and instances are plain text, so never put a secret there.

All three services are optional. Install the package of the service, such as `@notation/blueprints-aws-servicediscovery`, and import the classes from its path, such as `@notation/aws/resources/servicediscovery`.
