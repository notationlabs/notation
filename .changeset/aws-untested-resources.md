---
"@notation/aws": minor
---

Add seven AWS resources. They are untested, so plan and deploy refuse to replace them, and none has a Blood version.

From `@notation/aws/resources`:

- `dynamodb.DynamoDBBackup`
- `scheduler.ScheduleGroup`

From the path of an optional service, such as `@notation/aws/resources/kms`, which needs its own package:

- `ACMAcmeEndpoint` from `acm`, with `@notation/blueprints-aws-acm`
- `CodeDeployOnPremisesInstance` from `codedeploy`, with `@notation/blueprints-aws-codedeploy`
- `KMSAlias` from `kms`, with `@notation/blueprints-aws-kms`
- `Route53TrafficPolicyVersion` from `route53`, with `@notation/blueprints-aws-route53`
- `WAFV2APIKey` from `wafv2`, with `@notation/blueprints-aws-wafv2`
