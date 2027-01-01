---
"@notation/aws": minor
---

Add Amazon CloudFront as an optional service, with the package `@notation/blueprints-aws-cloudfront`. Import its resources from `@notation/aws/resources/cloudfront`:

- `CloudFrontCachePolicy`, `CloudFrontOriginRequestPolicy` and `CloudFrontOriginAccessControl`
- `CloudFrontKeyGroup`, `CloudFrontMonitoringSubscription`, `CloudFrontRealtimeLogConfig` and `CloudFrontContinuousDeploymentPolicy`, which are **Untested**, so deploy refuses to replace them

Deploy never takes over an existing resource. None of them has a Blood version.
