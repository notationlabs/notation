---
"@notation/aws": minor
---

Add 10 AWS resources. All are **Untested**: they only follow AWS's documentation, and deploy refuses to replace them. None has a Blood version.

- ECR: `ECRRegistryPolicy`, `ECRRegistryScanningConfiguration` and `ECRReplicationConfiguration` from `@notation/aws/resources/ecr`
- CloudWatch: `CloudWatchDashboard` and `CloudWatchInsightRule` from `@notation/aws/resources/cloudwatch`
- CloudFront: `CloudFrontKeyValueStore` from `@notation/aws/resources/cloudfront`
- AWS Config: `AWSConfigOrganizationConfigRule`, `AWSConfigOrganizationConformancePack`, `AWSConfigRetentionConfiguration` and `AWSConfigStoredQuery` from `@notation/aws/resources/config-service`

An account has the three ECR settings and the retention of AWS Config only once in each region. Deploy refuses an account that already has the setting. A lower `RetentionPeriodInDays` deletes the older history of AWS Config. Deploy therefore refuses to lower it, or to create the setting with fewer than 2557 days, unless you also set `DeleteOlderHistory: true`.
