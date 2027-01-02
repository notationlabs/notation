---
"@notation/aws": minor
---

Add Amazon Route 53 as an optional service, with the package `@notation/blueprints-aws-route53`. Import `AmazonRoute53HostedZone`, `AmazonRoute53ResourceRecordSet`, `AmazonRoute53HealthCheck` and `AmazonRoute53QueryLoggingConfig` from `@notation/aws/resources/route53`. They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. Deploy never takes over an existing resource. They have no Blood version.
