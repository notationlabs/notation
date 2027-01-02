---
"@notation/aws": minor
---

Add resources for five optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-lightsail`, and import its classes from `@notation/aws/resources/<service>`:

- `lightsail`: `LightsailBucket`, `LightsailCertificate`, `LightsailContactMethod`, `LightsailDiskSnapshot`, `LightsailDomain`, `LightsailInstanceSnapshot`, `LightsailLoadBalancerTlsCertificate`, `LightsailRelationalDatabase` and `LightsailRelationalDatabaseSnapshot`
- `apprunner`: `AppRunnerAutoScalingConfiguration` and `AppRunnerObservabilityConfiguration`
- `elastic-beanstalk`: `ElasticBeanstalkApplication` and `ElasticBeanstalkApplicationVersion`
- `workspaces`: `WorkSpacesAccountLink`
- `elastic-load-balancing`: `ElasticLoadBalancingPolicy`

These resources are untested, so deploy refuses to replace them. None of them has a Blood version.
