---
"@notation/aws": minor
---

Add five AWS resources. They are **Untested**, so plan and deploy refuse to replace them, and none has a Blood version. Import each from the path of its optional service, such as `@notation/aws/resources/route53`, and install the package of the service:

- `ElasticLoadBalancingV2Listener` from `elastic-load-balancing-v2`, with `@notation/blueprints-aws-elastic-load-balancing-v2`
- `SecretsManagerSecret` from `secrets-manager`, with `@notation/blueprints-aws-secrets-manager`. It doesn't set the value of the secret
- `SystemsManagerMaintenanceWindowTarget` from `ssm`, with `@notation/blueprints-aws-ssm`
- `AmazonRoute53TrafficPolicyInstance` and `AmazonRoute53VPCAssociationAuthorization` from `route53`, with `@notation/blueprints-aws-route53`
