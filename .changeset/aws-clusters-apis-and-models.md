---
"@notation/aws": minor
---

Add 17 AWS resources. All of them are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

API Gateway is part of `@notation/aws/resources`, as `apiGateway.APIGatewayV2PortalProduct` and `apiGateway.APIGatewayV2VpcLink`. For the other services, install the blueprint package, such as `@notation/blueprints-aws-batch`, and import the classes from the path of the service, such as `@notation/aws/resources/batch`:

- `appsync`: `AppSyncApi`, `AppSyncFunction` and `AppSyncGraphqlApi`, without its schema and environment variables
- `batch`: `BatchConsumableResource`
- `bedrock`: `BedrockAutomatedReasoningPolicy`, `BedrockCustomModel` and `BedrockMarketplaceModelEndpoint`
- `emr-containers`: `EMRContainersVirtualCluster`, `EMRContainersSecurityConfiguration` and `EMRContainersManagedEndpoint`, without its application configuration
- `kms`: `KMSCustomKeyStore`, for AWS CloudHSM only
- `rds`: `RDSBranch`
- `redshift`: `RedshiftCluster`. A destroy deletes its databases without a final snapshot
- `route53`: `AmazonRoute53ReusableDelegationSet`
- `sagemaker`: `SageMakerLeaderboard`
