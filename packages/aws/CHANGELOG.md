# @notation/aws

## 0.46.0

### Minor Changes

- 716b377: **Most of the new resources weren't tested against the real AWS or Cloudflare.** They only follow the provider's documentation, and are marked **Untested**. Some entries below call a resource Untested that a later live test covers. The docs page of each service has the current status.

  Before you upgrade, read the notes of `@notation/core` for this version. Everyone who deploys an app has to upgrade all `@notation/*` packages together, CI included, and you can't go back after the first deploy.

- e5ef31b: Add AWS AppSync and Amazon SES as optional services.

  - Install `@notation/blueprints-aws-appsync` and import `AppSyncApiCache`, `AppSyncChannelNamespace`, `AppSyncDataSource`, `AppSyncDomainName` and `AppSyncResolver` from `@notation/aws/resources/appsync`.
  - Install `@notation/blueprints-aws-sesv2` and import `SESv2ConfigurationSetEventDestination`, `SESv2ContactList`, `SESv2CustomVerificationEmailTemplate`, `SESv2DedicatedIpPool`, `SESv2EmailTemplate`, `SESv2MultiRegionEndpoint` and `SESv2TenantResourceAssociation` from `@notation/aws/resources/sesv2`.

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.

- 412ba17: Add the REST APIs of API Gateway as an optional service. Install `@notation/blueprints-aws-api-gateway` and import from `@notation/aws/resources/api-gateway-rest`:

  - `APIGatewayRestApi`, `APIGatewayResource`, `APIGatewayResourceMethod`, `APIGatewayMethodResponse`, `APIGatewayIntegration`, `APIGatewayIntegrationResponse` and `APIGatewayGatewayResponse`
  - `APIGatewayDeployment` and `APIGatewayStage`. `restApiDeployment` makes another deployment each time the API changes
  - `APIGatewayModel`, `APIGatewayRequestValidator` and `APIGatewayAuthorizer`
  - `APIGatewayApiKey`, `APIGatewayUsagePlan` and `APIGatewayUsagePlanKey`
  - `APIGatewayDomainName` and `APIGatewayBasePathMapping`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version. Headers and stage variables that hold a secret have params of their own, `SecretRequestHeaders` and `SecretVariables`, which only take credentials.

- c928457: Add 23 resources of 14 optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-mq`, and import its classes from the path of the service, such as `@notation/aws/resources/mq`:

  - `appflow`: `AppflowFlow`
  - `application-signals`: `ApplicationSignalsServiceLevelObjective`
  - `config-service`: `AWSConfigAggregationAuthorization` and `AWSConfigConnector`
  - `dataexchange`: `DataExchangeEventAction` and `DataExchangeRevision`
  - `deadline`: `DeadlineCloudFarmMember`, `DeadlineCloudFleetMember`, `DeadlineCloudLicenseEndpoint`, `DeadlineCloudMeteredProduct`, `DeadlineCloudQueueEnvironment` and `DeadlineCloudQueueMember`
  - `ecr-public`: `ECRPublicPremiumRepository` and `ECRPublicRepository`
  - `fis`: `FisExperimentTemplate` and `FisTargetAccountConfiguration`
  - `gameliftstreams`: `GameLiftStreamsApplication`
  - `greengrassv2`: `GreengrassV2ComponentVersion`
  - `location`: `LocationKey`
  - `macie2`: `Macie2Member`
  - `mq`: `MQUser`
  - `s3tables`: `S3TablesNamespace`
  - `xray`: `XRaySamplingRule`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- 6d35d0d: Mark the main AWS AppSync resources as tested, because their live tests now pass: `AppSyncGraphqlApi`, `AppSyncGraphqlSchema`, `AppSyncDataSource`, `AppSyncFunction`, `AppSyncResolver`, `AppSyncApi`, `AppSyncChannelNamespace` and `AppSyncAccessKey`. The AppSync page says what the tests cover. None has a Blood version.

  The tests found these problems, which are fixed:

  - An `AppSyncDataSource` couldn't be used with an Event API, because it required `MetricsConfig`, which Event APIs refuse. `MetricsConfig` and `Description` are now optional, and so is the `MetricsConfig` of an `AppSyncResolver`.
  - Each deploy updated an API with an OpenID Connect provider, a Lambda authorizer or a `LogConfig`, and a data source with a `DynamodbConfig`, if the config left out a member that AppSync fills in.
  - Deploy refused to remove most optional settings, so you couldn't move an API from one way to sign in to another, or a function from mapping templates to code. It now removes them. Deploy can also remove the `Description` of an `AppSyncAccessKey`.
  - Deploy couldn't repair a function or resolver that someone had moved between mapping templates and code, or between a unit and a pipeline resolver.

  Deploy still refuses to replace these resources, because that would cut off clients. You can now override that with `--override-loss-protection`. Only an `AppSyncGraphqlSchema` can move to another API, because the old API keeps its schema.

- f6923f5: Add 27 AWS resources. All are **Untested**, and none has a Blood version.

  - Athena: `AthenaNamedQuery`
  - Budgets: `BudgetsBudget`
  - CloudHSM: `CloudHSMV2Cluster`
  - CloudTrail: `CloudTrailDashboard`
  - CodeArtifact: `CodeArtifactDomain`
  - CodeCommit: `CodeCommitApprovalRuleTemplateAssociation`
  - CodePipeline: `CodePipelineWebhook`
  - Cost Explorer: `CostExplorerCostCategory`
  - DevOps Guru: `DevOpsGuruNotificationChannel`
  - DocumentDB: `DocDBElasticCluster`
  - Elastic VMware Service: `EVSEnvironment`
  - HealthLake: `HealthLakeFhirDatastore`
  - IAM Roles Anywhere: `RolesAnywhereCrl`
  - Inspector: `Inspector2CodeSecurityScanConfiguration`
  - Kinesis Video Streams: `KinesisVideoSignalingChannel`
  - MemoryDB: `MemoryDBUser`
  - MWAA Serverless: `MWAAServerlessWorkflow`
  - Neptune Analytics: `NeptuneAnalyticsGraphSnapshot`
  - Network Manager: `NetworkManagerNetworkScope`
  - OpenSearch memory: `AmazonOpenSearchMemorySpace`
  - Parallel Computing Service: `PCSQueue`
  - Payment Cryptography: `PaymentCryptographyAlias`
  - QuickSight: `QuickSightRoleMembership`
  - Rekognition: `RekognitionProject`
  - Resource Groups: `ResourceGroupsTagSyncTask`
  - S3 Files: `S3FilesMountTarget`
  - User Notifications contacts: `NotificationsContactsEmailContact`

  Some settings can hold a secret that Notation would store as plain text, so these resources leave them out: the passwords of a MemoryDB user, the token of a CodePipeline webhook, the licence keys of an EVS environment, the environment variables of an MWAA Serverless workflow, the memory strategies of an OpenSearch memory space and the filter of a budget.

  These services are optional. Install the package of the service, such as `@notation/blueprints-aws-pcs`, and import the classes from its path, such as `@notation/aws/resources/pcs`.

- 883ec8e: Add 31 resources of 16 optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-datasync`, and import its classes from the path of the service, such as `@notation/aws/resources/datasync`:

  - `backup`: `BackupAccessPoint` and `BackupSelection`
  - `backup-gateway`: `BackupGatewayGateway` and `BackupGatewayHypervisor`
  - `bedrock-data-automation`: `BedrockDataAutomationLibrary` and `BedrockDataAutomationProject`
  - `billingconductor`: `BillingConductorPricingRule`
  - `codebuild`: `CodeBuildFleet` and `CodeBuildReportGroup`
  - `codedeploy`: `CodeDeployApplication` and `CodeDeployDeploymentGroup`
  - `database-migration-service`: `DatabaseMigrationServiceEndpoint` and `DatabaseMigrationServiceReplicationTask`
  - `dataexchange`: `DataExchangeDataGrant` and `DataExchangeDataSet`
  - `datasync`: `DataSyncAgent` and `DataSyncTask`
  - `devops-agent`: `DevOpsAgentAgentSpace` and `DevOpsAgentRegisteredService`
  - `directory-service`: `DirectoryServiceAdAssessment` and `DirectoryServiceCertificate`
  - `emr`: `EMRStudio`
  - `eventbridgev2`: `EventBridgeV2EventBus` and `EventBridgeV2EventSource`
  - `global-accelerator`: `GlobalAcceleratorAccelerator` and `GlobalAcceleratorCustomRoutingAccelerator`
  - `wafv2`: `WAFV2IPSet` and `WAFV2RegexPatternSet`
  - `workspaces-web`: `WorkSpacesWebDataProtectionSettings`, `WorkSpacesWebIpAccessSettings` and `WorkSpacesWebSessionLogger`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- 9724c98: Add 7 AWS resources. None has a Blood version.

  - AWS Batch: `BatchComputeEnvironment`, `BatchJobQueue` and `BatchJobDefinition`
  - CodeBuild: `CodeBuildProject`
  - CodePipeline: `CodePipelinePipeline`, which is **Untested**
  - EC2: `EC2VpcEndpoint`, and `EC2FlowLog`, which is **Untested**

  The services are optional. Install the package of the service, such as `@notation/blueprints-aws-batch`, and import the classes from its path, such as `@notation/aws/resources/batch`.

  These classes refuse settings that can hold a secret, such as the plain environment variables of a job or a build, because the state would store them as text. Their docs say what to use instead.

- 59c118c: Add 12 resources of 4 optional AWS services:

  - `codebuild`: `CodeBuildWebhook`, `CodeBuildManualWebhook` and `CodeBuildSourceCredential`
  - `database-migration-service`: `DatabaseMigrationServiceReplicationConfig` and `DatabaseMigrationServiceReplicationInstance`
  - `elastic-beanstalk`: `ElasticBeanstalkConfigurationTemplate` and `ElasticBeanstalkEnvironment`
  - `lightsail`: `LightsailDisk`, `LightsailGeneratedKeyPair`, `LightsailInstance`, `LightsailKeyPair` and `LightsailStaticIp`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version. The private key of `LightsailGeneratedKeyPair`, and the address and secret of `CodeBuildManualWebhook`, are credentials that the state never holds.

- 6b3a451: Add resources for four optional services. Install the package of the service, such as `@notation/blueprints-aws-bedrock-agent`, and import the classes from its path:

  - `@notation/aws/resources/bedrock-agent`: `BedrockAgentAgent`, `BedrockAgentAgentActionGroup`, `BedrockAgentAgentAlias`, `BedrockAgentDataSource`, `BedrockAgentFlow`, `BedrockAgentFlowAlias`, `BedrockAgentKnowledgeBase`, `BedrockAgentPrompt` and `BedrockAgentRetrievalInstruction`
  - `@notation/aws/resources/bedrock-agentcore-control`: `BedrockAgentCoreControlBrowser`, `BedrockAgentCoreControlBrowserProfile`, `BedrockAgentCoreControlCapacityProvider`, `BedrockAgentCoreControlCodeInterpreter`, `BedrockAgentCoreControlConsentPortal`, `BedrockAgentCoreControlDataset`, `BedrockAgentCoreControlEvaluator`, `BedrockAgentCoreControlGatewayTarget`, `BedrockAgentCoreControlPaymentConnector`, `BedrockAgentCoreControlPaymentManager`, `BedrockAgentCoreControlPolicy` and `BedrockAgentCoreControlPolicyEngine`
  - `@notation/aws/resources/guardduty`: `GuardDutyIpSet`, `GuardDutyThreatEntitySet`, `GuardDutyThreatIntelSet` and `GuardDutyTrustedEntitySet`
  - `@notation/aws/resources/securityhub`: `SecurityHubActionTarget`, `SecurityHubAutomationRuleV2`, `SecurityHubConfigurationPolicy`, `SecurityHubConnectorV2` and `SecurityHubInsight`

  All of them are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of the resources has a Blood version.

- ca0f8ee: Add seven resources of Amazon Bedrock. Install `@notation/blueprints-aws-bedrock`, and import the classes from `@notation/aws/resources/bedrock`:

  - `BedrockGuardrail` and `BedrockGuardrailVersion` check the prompts and answers of a model
  - `BedrockImportedModel` imports a model from S3
  - `BedrockCustomModelDeployment` serves a custom model on demand
  - `BedrockProvisionedModelThroughput` buys capacity for a model. `CommitmentDuration` is required, because a commitment can't be ended early
  - `BedrockPromptRouter` sends each prompt to one of two models
  - `BedrockResourcePolicy` lets other accounts use a guardrail, a model or a knowledge base

  All of them are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- cbb0934: Add 17 resources of optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-transcribe`, and import its classes from the path of the service, such as `@notation/aws/resources/transcribe`:

  - `bedrock`: `BedrockInferenceProfile`
  - `bedrock-agent`: `BedrockAgentFlowVersion`
  - `bedrock-agentcore-control`: `BedrockAgentCoreControlAgentRuntimeEndpoint`, `BedrockAgentCoreControlHarnessEndpoint`, `BedrockAgentCoreControlGatewayRule`, `BedrockAgentCoreControlGatewayRateLimit`, `BedrockAgentCoreControlWorkloadIdentity` and `BedrockAgentCoreControlApiKeyCredentialProvider`
  - `lex-models-v2`: `AmazonLexV2BotVersion`, `AmazonLexV2BotReplica` and `AmazonLexV2ResourcePolicy`
  - `transcribe`: `TranscribeVocabulary`, `TranscribeVocabularyFilter` and `TranscribeCallAnalyticsCategory`
  - `rekognition`: `RekognitionCollection` and `RekognitionDataset`
  - `qbusiness`: `QBusinessWebExperience`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- 3317b54: Add 25 AWS resources. All of them are **Untested**, and none has a Blood version.

  - Agent Registry: `AgentRegistryControlPublisher`
  - AppFabric: `AppFabricAppBundle`
  - Application Auto Scaling: `ApplicationAutoScalingScalingPolicy`
  - AppRegistry: `ServiceCatalogAppRegistryApplication` and `ServiceCatalogAppRegistryAttributeGroup`
  - CloudWatch Synthetics: `CloudWatchSyntheticsGroupMembership`
  - IAM Identity Center: `IAMIdentityCenterApplication`, `IAMIdentityCenterPermissionSet` and `IdentityStoreGroupMembership`
  - IVS Chat: `IVSChatRoom` and `IVSChatLoggingConfiguration`
  - Lightsail: `LightsailContainerImage`
  - Macie: `Macie2AllowList` and `Macie2FindingsFilter`
  - MediaTailor: `MediaTailorPlaybackConfiguration` and `MediaTailorFunction`
  - Amazon MQ: `MQConfiguration`
  - OpenSearch Service: `OpenSearchApplication` and `OpenSearchIngestionStream`
  - Resilience Hub: `ResilienceHubApp` and `ResilienceHubResiliencyPolicy`
  - S3 Tables: `S3TablesTableBucket` and `S3TablesStorageLensConfiguration`
  - Verified Permissions: `VerifiedPermissionsPolicy` and `VerifiedPermissionsPolicyTemplate`

  The services are optional. Install the package of the service, such as `@notation/blueprints-aws-ivschat`, and import the classes from its path, such as `@notation/aws/resources/ivschat`.

  The MediaTailor classes refuse the headers and the body of a request, because they can hold a secret that the state would store as text.

- a0e54d4: Add 12 AWS resources. All are Untested, so plan and deploy refuse to replace them, and none has a Blood version.

  - Classic Load Balancing: `ElasticLoadBalancingLoadBalancer`, `ElasticLoadBalancingListener`, `ElasticLoadBalancingBackendServerPolicies` and `ElasticLoadBalancingInstanceRegistration`
  - Elastic Load Balancing: `ElasticLoadBalancingV2TargetRegistration`, `ElasticLoadBalancingV2TrustStore` and `ElasticLoadBalancingV2TrustStoreRevocation`
  - AWS Cloud Map: `CloudMapHttpNamespace`, `CloudMapPrivateDnsNamespace`, `CloudMapPublicDnsNamespace`, `CloudMapService` and `CloudMapInstance`

  Deploy waits until a removed instance or target has finished its requests, which can take up to an hour. Destroying a DNS namespace of Cloud Map also deletes its hosted zone in Route 53. The attributes of Cloud Map services and instances are plain text, so never put a secret there.

  All three services are optional. Install the package of the service, such as `@notation/blueprints-aws-servicediscovery`, and import the classes from its path, such as `@notation/aws/resources/servicediscovery`.

- 61aac13: Add 32 resources for 4 optional AWS services. Install the blueprint package of a service, such as `@notation/blueprints-aws-kendra`, and import its classes from the path of the service, such as `@notation/aws/resources/kendra`:

  - `cleanrooms`: `CleanRoomsCollaboration`, `CleanRoomsConfiguredTable`, `CleanRoomsConfiguredTableAssociation`, `CleanRoomsAnalysisTemplate`, `CleanRoomsIntermediateTable`, `CleanRoomsIdNamespaceAssociation`, `CleanRoomsIdMappingTable` and `CleanRoomsConfiguredAudienceModelAssociation`
  - `kendra`: `KendraIndex`, `KendraDataSource`, `KendraFaq`, `KendraThesaurus`, `KendraQuerySuggestionsBlockList`, `KendraFeaturedResultsSet`, `KendraAccessControlConfiguration` and `KendraExperience`
  - `mailmanager`: `MailManagerIngressPoint`, `MailManagerTrafficPolicy`, `MailManagerRuleSet`, `MailManagerArchive`, `MailManagerRelay`, `MailManagerAddressList`, `MailManagerAddonSubscription` and `MailManagerAddonInstance`
  - `mediaconnect`: `MediaConnectFlow`, `MediaConnectGateway`, `MediaConnectBridge`, `MediaConnectRouterNetworkInterface`, `MediaConnectRouterInput`, `MediaConnectRouterOutput`, `MediaConnectSourceEndpoint` and `MediaConnectDestinationEndpoint`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.

- 435a530: Add CloudFront distributions, ACM certificates and AWS WAF web ACLs. None has a Blood version.

  - `ACMCertificate` requests a public certificate with DNS validation, or one of a private CA. Import it from `@notation/aws/resources/acm`.
  - `CloudFrontDistribution` is **Untested**. The value of a custom origin header must be a credential. Import it from `@notation/aws/resources/cloudfront`.
  - `WAFV2WebACL` and `WAFV2WebACLAssociation` are **Untested**. Import them from `@notation/aws/resources/wafv2`.

  Deploy refuses to replace any of them.

- 18b557c: Mark `CloudFrontKeyGroup`, `CloudFrontResponseHeadersPolicy` and `CloudFrontKeyValueStore` as tested, because their live tests on AWS now pass. Deploy refuses to replace a `CloudFrontKeyValueStore`, also if its `Name` changes, because a new store would lose the key-value pairs. `CloudFrontDistribution` and `CloudFrontContinuousDeploymentPolicy` are still **Untested**.

  The tests found these problems, which are fixed:

  - Each deploy updated a resource if the config left out a member of an object for which AWS returns a default, such as `AccessControlExposeHeaders` of a `CloudFrontResponseHeadersPolicy` or `EnableAcceptEncodingBrotli` of a `CloudFrontCachePolicy`. Deploy now ignores a default that AWS documents, and still notices any other value. This also fixes resources of Managed Service for Prometheus, API Gateway, App Runner, Customer Profiles, EventBridge, Image Builder, IVS, Kinesis Video Streams, Location, MediaPackage, MediaTailor, Network Security Manager, Timestream and Transfer Family, and the `CloudFrontVpcOrigin`.
  - Each deploy could update a `CloudFrontKeyGroup`, `CloudFrontCachePolicy`, `CloudFrontOriginRequestPolicy` or `CloudFrontRealtimeLogConfig`, because CloudFront returns their lists in another order. Deploy now ignores the order.

- 57c6f93: Add nine resources for three optional services. All are **Untested**, and none has a Blood version. They only follow AWS's documentation, and deploy refuses to replace them. Install the package of the service, such as `@notation/blueprints-aws-cloudtrail`, and import the classes from its path:

  - `@notation/aws/resources/cloudtrail`: `CloudTrailTrail` and `CloudTrailEventDataStore`
  - `@notation/aws/resources/guardduty`: `GuardDutyDetector`, `GuardDutyFilter` and `GuardDutyMalwareProtectionPlan`
  - `@notation/aws/resources/config-service`: `AWSConfigConfigurationRecorder`, `AWSConfigDeliveryChannel`, `AWSConfigConfigRule` and `AWSConfigConformancePack`

  Deploy starts a new trail, and starts the configuration recorder once it has a delivery channel. Deploy lowers the retention of an event data store only if `DeleteOlderEvents` is `true`, because that deletes the older events.

- 35cc32f: Add `cloudwatchLogs.CloudWatchLogsMetricFilter` to `@notation/aws/resources`. It publishes a CloudWatch metric from the events of a log group that match a pattern. Deploy refuses to create a filter whose name is taken in the log group. The resource has no Blood version.
- c124333: Add 17 AWS resources. All of them are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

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

- 3d53245: Add Amazon Cognito user pools as an optional service. Install `@notation/blueprints-aws-cognito-identity-provider` and import `CognitoUserPool`, `CognitoUserPoolClient`, `CognitoGroup`, `CognitoResourceServer`, `CognitoIdentityProvider` and `CognitoUserPoolDomain` from `@notation/aws/resources/cognito-identity-provider`. Deploy refuses changes that would lose the users of a pool, and keeps the settings that your code doesn't set. If your code sets only some members of an object, such as `LambdaConfig`, a change to that object removes the others. It can't turn on authenticator apps, codes by email or passkeys. Deploy refuses to replace `CognitoIdentityProvider` and `CognitoUserPoolDomain`, because users couldn't sign in until the new one exists. A domain of your own and identity providers other than Google are untested. The resources have no Blood version.
- addfa5b: Add 23 resources for Amazon Connect, to import from `@notation/aws/resources/connect` after you install `@notation/blueprints-aws-connect`:

  - The instance: `ConnectInstance`, `ConnectApprovedOrigin`, `ConnectSecurityKey` and `ConnectLambdaFunctionAssociation`
  - Contact points and hours: `ConnectPhoneNumber`, `ConnectEmailAddress` and `ConnectHoursOfOperationOverride`
  - Users: `ConnectUser`, `ConnectUserHierarchyGroup` and `ConnectQuickConnect`
  - Flows: `ConnectContactFlowAlias`, `ConnectContactFlowModuleAlias`, `ConnectPrompt`, `ConnectVocabulary`, `ConnectDataTable` and `ConnectTaskTemplate`
  - Rules and analytics: `ConnectRule`, `ConnectExtractionDefinition`, `ConnectMetric`, `ConnectAnalyticsWidget` and `ConnectAnalyticsDashboard`
  - Workspaces: `ConnectView` and `ConnectWorkspace`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.

- 7a6a030: Add 25 resources of 11 optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-comprehend`, and import its classes from the path of the service, such as `@notation/aws/resources/comprehend`:

  - `auditmanager`: `AuditManagerAssessment` and `AuditManagerControl`
  - `codeconnections`: `CodeConnectionsHost` and `CodeConnectionsRepositoryLink`
  - `comprehend`: `ComprehendDocumentClassifier`, `ComprehendEntityRecognizer` and `ComprehendFlywheel`
  - `connectcases`: `ConnectCasesDomain`
  - `controltower`: `ControlTowerEnabledBaseline` and `ControlTowerEnabledControl`
  - `eks`: `EKSAccessPolicyAssociation` and `EKSPodIdentityAssociation`
  - `gamelift`: `GameLiftAlias` and `GameLiftBuild`
  - `notifications`: `NotificationsChannel`, `NotificationsEventRule` and `NotificationsNotificationConfiguration`
  - `observabilityadmin`: `ObservabilityAdminConnector` and `ObservabilityAdminTelemetryRule`
  - `pca-connector-ad`: `PCAConnectorADConnector`, `PCAConnectorADDirectoryRegistration` and `PCAConnectorADTemplate`
  - `service-catalog`: `ServiceCatalogPortfolioProductAssociation`, `ServiceCatalogProvisioningArtifact` and `ServiceCatalogTagOptionAssociation`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- f1a35d1: Add resources of eight optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-memorydb`, and import its classes from `@notation/aws/resources/<service>`:

  - `database-migration-service`: `DatabaseMigrationServiceReplicationSubnetGroup`, `DatabaseMigrationServiceInstanceProfile`, `DatabaseMigrationServiceMigrationProject`, `DatabaseMigrationServiceDataMigration` and `DatabaseMigrationServiceEventSubscription`
  - `docdb`: `DocDBSubnetGroup`, `DocDBInstance` and `DocDBClusterSnapshot`
  - `docdb-elastic`: `DocDBElasticClusterSnapshot`
  - `neptune`: `NeptuneDBSubnetGroup`, `NeptuneDBClusterEndpoint`, `NeptuneDBClusterSnapshot` and `NeptuneGlobalCluster`
  - `neptune-graph`: `NeptuneAnalyticsPrivateGraphEndpoint`
  - `memorydb`: `MemoryDBSubnetGroup`, `MemoryDBCluster` and `MemoryDBMultiRegionCluster`
  - `dax`: `DAXSubnetGroup` and `DAXParameterGroup`
  - `keyspaces`: `KeyspacesUserDefinedType`

  They are all untested, so deploy refuses to replace them. None of them has a Blood version.

- da33dff: Add 27 optional AWS resources. Install the package of the service that you use, and import its classes from `@notation/aws/resources/<service>`:

  - Amazon DataZone (`datazone`): `DataZoneDomain`, `DataZoneDomainUnit`, `DataZoneProject`, `DataZoneProjectProfile`, `DataZoneEnvironment`, `DataZoneEnvironmentAction`, `DataZoneEnvironmentBlueprint`, `DataZoneEnvironmentProfile`, `DataZoneDataSource`, `DataZoneSubscriptionTarget`, `DataZoneGlossaryTerm`, `DataZoneAsset`, `DataZoneAssetFilter`, `DataZoneDataProduct` and `DataZoneRule`
  - AWS Elemental MediaLive (`medialive`): `MediaLiveInput`, `MediaLiveMultiplex`, `MediaLiveNetwork`, `MediaLiveCluster`, `MediaLiveNode`, `MediaLiveSdiSource`, `MediaLiveSignalMap`, `MediaLiveCloudWatchAlarmTemplate`, `MediaLiveCloudWatchAlarmTemplateGroup`, `MediaLiveEventBridgeRuleTemplate`, `MediaLiveEventBridgeRuleTemplateGroup` and `MediaLiveReservation`

  They are all **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- 040cc6c: Add seven optional AWS services. Install the package of each one that you use, and import its classes from `@notation/aws/resources/<service>`:

  - Amazon DataZone (`datazone`): `DataZoneFormType`, `DataZoneAssetType`, `DataZoneGlossary`, `DataZoneDesignation` and `DataZoneSubscriptionGrant`
  - WorkSpaces Secure Browser (`workspaces-web`): `WorkSpacesWebBrowserSettings`, `WorkSpacesWebUserSettings`, `WorkSpacesWebNetworkSettings`, `WorkSpacesWebTrustStore` and `WorkSpacesWebUserAccessLoggingSettings`
  - S3 access points and Access Grants (`s3-control`): `S3ControlAccessPoint`, `S3ControlObjectLambdaAccessPoint`, `S3ControlAccessGrantsLocation` and `S3ControlAccessGrant`
  - Amazon Q in Connect (`qconnect`): `QConnectAssistantAssociation`, `QConnectContentAssociation`, `QConnectAIPromptVersion`, `QConnectAIGuardrailVersion` and `QConnectAIAgentVersion`
  - AWS HealthOmics (`omics`): `OmicsVariantStore`, `OmicsAnnotationStore`, `OmicsAnnotationStoreVersion` and `OmicsConfiguration`
  - AWS Private CA (`acm-pca`): `ACMPCACertificateAuthority`, `ACMPCAPermission` and `ACMPCACertificateAuthorityAssociation`
  - IAM Access Analyzer (`accessanalyzer`): `AccessAnalyzerArchiveRule`

  They are all **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- ae82529: Add 18 AWS resources. All are Untested, and none has a Blood version.

  - API Gateway, in `apiGateway` of `@notation/aws/resources`: `APIGatewayV2DomainName`, `APIGatewayV2ApiMapping`, `APIGatewayV2Deployment`, `APIGatewayV2Model`, `APIGatewayV2ProductPage` and `APIGatewayV2ProductRestEndpointPage`
  - Amplify: `AmplifyDomainAssociation`, `AmplifyWebhook` and `AmplifyBackendEnvironment`
  - CodeArtifact: `CodeArtifactRepository` and `CodeArtifactPackageGroup`
  - CodeCommit: `CodeCommitBranch`
  - CodeConnections: `CodeConnectionsSyncConfiguration`
  - CodePipeline: `CodePipelineCustomActionType`
  - CodeStar Notifications: `CodestarNotificationsNotificationRule`
  - EventBridge Schemas: `SchemasRegistry`, `SchemasSchema` and `SchemasDiscoverer`

  All services except API Gateway are optional. Install the package of the service, such as `@notation/blueprints-aws-amplify`, and import the classes from its path, such as `@notation/aws/resources/amplify`.

- 8e02822: Add 31 resources of 5 optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-ivs`, and import its classes from the path of the service, such as `@notation/aws/resources/ivs`:

  - `appconfig`: `AppConfigApplication`, `AppConfigConfigurationProfile`, `AppConfigDeploymentStrategy`, `AppConfigEnvironment` and `AppConfigExperimentDefinition`
  - `cleanroomsml`: `CleanRoomsMLAudienceGenerationJob`, `CleanRoomsMLAudienceModel`, `CleanRoomsMLConfiguredAudienceModel`, `CleanRoomsMLConfiguredModelAlgorithm`, `CleanRoomsMLConfiguredModelAlgorithmAssociation` and `CleanRoomsMLTrainingDataset`
  - `device-farm`: `DeviceFarmDevicePool`, `DeviceFarmInstanceProfile`, `DeviceFarmNetworkProfile`, `DeviceFarmProject`, `DeviceFarmTestGridProject` and `DeviceFarmVPCEConfiguration`
  - `ivs`: `IvsAdConfiguration`, `IvsChannel`, `IvsFailoverSlateConfiguration`, `IvsPlaybackKeyPair`, `IvsPlaybackRestrictionPolicy`, `IvsRecordingConfiguration` and `IvsStreamKey`
  - `workmail`: `WorkMailAlias`, `WorkMailAvailabilityConfiguration`, `WorkMailGroup`, `WorkMailImpersonationRole`, `WorkMailMobileDeviceAccessRule`, `WorkMailResource` and `WorkMailUser`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- 0d3b3a7: Add 28 AWS resources. All are Untested, and none has a Blood version.

  - Directory Service: `DirectoryServiceTrust`, `DirectoryServiceConditionalForwarder`, `DirectoryServiceLogSubscription`, `DirectoryServiceSnapshot`, `DirectoryServiceClientAuthentication`, `DirectoryServiceCaEnrollmentPolicy` and `DirectoryServiceDirectoryDataAccess`
  - Entity Resolution: `EntityResolutionSchemaMapping`, `EntityResolutionIdNamespace` and `EntityResolutionIdMappingWorkflow`
  - Elastic VMware Service: `EVSEnvironmentHost` and `EVSVmEntitlement`
  - IoT Core: `IoTCommand`, `IoTPackageVersion`, `IoTProvisioningTemplate` and `IoTSecurityProfileAttachment`
  - Lambda Core: `LambdaCoreRuntime`, `LambdaCoreRuntimeVersion`, `LambdaCoreRuntimeAlias` and `LambdaCoreNetworkConnector`
  - MediaConvert: `MediaConvertQueue` and `MediaConvertPreset`
  - MediaPackage VOD: `MediaPackageVodPackagingGroup`, `MediaPackageVodPackagingConfiguration` and `MediaPackageVodAsset`
  - Resilience Hub: `ResilienceHubV2InputSource`, `ResilienceHubV2Assertion` and `ResilienceHubV2TestTemplate`

  These services are optional. Install the package of the service, such as `@notation/blueprints-aws-evs`, and import the classes from its path, such as `@notation/aws/resources/evs`.

- 925a8e5: Add EC2 instances and Auto Scaling groups.

  - Import `EC2LaunchTemplate`, `EC2Instance`, `EC2Volume` and `EC2ElasticIp` from `@notation/aws/resources/ec2`.
  - Import `AutoScalingGroup` from `@notation/aws/resources/auto-scaling`.

  Deploy never takes over an existing launch template or group, never stops an instance, and never makes a volume smaller. `EC2Instance`, `EC2Volume` and `EC2ElasticIp` are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of the five has a Blood version.

- b0e28d7: Add 14 **Untested** AWS resources. They follow AWS's documentation, and deploy never replaces them:

  - EC2: `EC2NatGateway`, `EC2SecurityGroupVpcAssociation`, `EC2RouteServerAssociation`, `EC2RouteServerPropagation`, `EC2TransitGatewayRouteTablePropagation`, `EC2TransitGatewayMulticastGroupMember`, `EC2IpamPrefixListResolverTarget`, `EC2SnapshotLock`, `EC2WindowsFastLaunch` and `EC2AwsNetworkPerformanceMetricSubscription`
  - KMS: `KMSKey`
  - RDS: `RDSEventSubscription`
  - CloudFront: `CloudFrontFieldLevelEncryptionProfile` and `CloudFrontResourcePolicy`

  Destroying a `KMSKey` makes everything encrypted with it unreadable after 30 days. None of the resources has a Blood version.

- 1a718b9: Add 24 AWS resources. All are Untested, and none has a Blood version.

  - EC2: `EC2CapacityManagerDataExport`, `EC2ClientVpnTargetNetwork`, `EC2InstanceEventWindow`, `EC2IpamExternalResourceVerificationToken`, `EC2IpamPrefixListResolver`, `EC2IpamScope`, `EC2NetworkInsightsAccessScopeAnalysis`, `EC2NetworkInsightsAnalysis`, `EC2PlacementGroup`, `EC2TransitGateway` and `EC2VerifiedAccessTrustProvider`
  - Lambda Web Functions: `LambdaWebFunction`, `LambdaWebFunctionEndpoint` and `LambdaWebFunctionRevision`
  - CloudFront: `CloudFrontConnectionGroup`, `CloudFrontResponseHeadersPolicy`, `CloudFrontTrustStore` and `CloudFrontVpcOrigin`
  - CloudWatch: `CloudWatchAlarmMuteRule`
  - CloudWatch Logs: `CloudWatchLogsDeliveryDestination`, `CloudWatchLogsDeliverySource` and `CloudWatchLogsScheduledQuery`
  - ECR: `ECRPullTimeUpdateExclusion`
  - IAM: `IAMServerCertificate`

  CloudWatch Logs and IAM are included. The other services are optional. Install the package of the service, such as `@notation/blueprints-aws-lambda-web`, and import the classes from its path, such as `@notation/aws/resources/lambda-web`.

- 59b61fe: Add EC2 networking as an optional AWS service, with the package `@notation/blueprints-aws-ec2`. Import these classes from `@notation/aws/resources/ec2`:

  - `EC2Vpc`, `EC2Subnet` and `EC2InternetGateway`
  - `EC2RouteTable`, `EC2Route` and `EC2RouteTableAssociation`
  - `EC2SecurityGroup` and `EC2SecurityGroupRule`

  Deploy never takes over an existing network resource. None of them has a Blood version.

- 583c966: Add 16 more EC2 resources. Import them from `@notation/aws/resources/ec2`:

  - Traffic mirroring: `EC2TrafficMirrorTarget`, `EC2TrafficMirrorFilterRule` and `EC2TrafficMirrorSession`
  - Access and capacity: `EC2NetworkInterfacePermission`, `EC2CapacityReservationFleet` and `EC2MetricCategory`
  - Secondary networks: `EC2SecondaryNetwork`, `EC2SecondarySubnet`, `EC2VirtualEdgeNetworkGateway`, `EC2VirtualEdgeNetworkGatewayRouteTable` and `EC2VirtualEdgeNetworkGatewayRouteTableAssociation`
  - Outposts: `EC2LocalGatewayRouteTable`, `EC2LocalGatewayRouteTableVpcAssociation`, `EC2LocalGatewayVirtualInterfaceGroup`, `EC2LocalGatewayVirtualInterface` and `EC2LocalGatewayRouteTableVirtualInterfaceGroupAssociation`

  All of them are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- b5c7f3a: Add 31 **Untested** EC2 resources to `@notation/aws/resources/ec2`. They follow AWS's documentation, and deploy never replaces them:

  - Inside a VPC: `EC2DhcpOptions`, `EC2NetworkAcl`, `EC2InstanceConnectEndpoint`, `EC2VpcBlockPublicAccessExclusion`, `EC2VpcEndpointConnectionNotification`, `EC2VpcPeeringConnection` and `EC2CarrierGateway`
  - VPN: `EC2VpnGateway` and `EC2VpnConcentrator`
  - Route servers: `EC2RouteServer`, `EC2RouteServerEndpoint` and `EC2RouteServerPeer`
  - Secondary networks: `EC2SecondaryNetworkAcl`, `EC2SecondaryNetworkAclAssociation` and `EC2VirtualEdgeNetworkRouteServerPeer`
  - Transit gateways: `EC2TransitGatewayRouteTable`, `EC2TransitGatewayPrefixListReference`, `EC2TransitGatewayRouteTableAnnouncement`, `EC2TransitGatewayPolicyTable`, `EC2TransitGatewayPolicyTableEntry`, `EC2TransitGatewayPeeringAttachment`, `EC2TransitGatewayConnect`, `EC2TransitGatewayConnectPeer`, `EC2TransitGatewayMulticastDomain` and `EC2TransitGatewayMeteringPolicy`
  - Instances and storage: `EC2KeyPair`, `EC2Snapshot`, `EC2ImageUsageReport` and `EC2PublicIpv4Pool`
  - Network analysis: `EC2NetworkInsightsPath` and `EC2NetworkInsightsAccessScope`

  Destroying an `EC2Snapshot` deletes the backup. None of the resources has a Blood version.

- 0b51210: Add 12 **Untested** EC2 resources to `@notation/aws/resources/ec2`. They follow AWS's documentation, and deploy never replaces them:

  - Instances and storage: `EC2VolumeAttachment` and `EC2NetworkInterface`
  - Inside a VPC: `EC2NetworkAclEntry`, `EC2VpcCidrBlockAssociation`, `EC2ManagedPrefixList` and `EC2VpcEndpointService`
  - VPN: `EC2CustomerGateway` and `EC2VpnConnection`
  - Transit gateways: `EC2TransitGatewayVpcAttachment` and `EC2TransitGatewayRoute`
  - IP addresses: `EC2Ipam` and `EC2IpamPool`

  Notation never takes, shows or stores the pre-shared keys of a VPN connection. Deploy never forces a volume off an instance, and never deletes the pools of an IPAM with it. None of the resources has a Blood version.

- f33b42d: Add 10 resources of Amazon EC2. Import them from `@notation/aws/resources/ec2`:

  - `EC2ClientVpnEndpoint`, `EC2ClientVpnRoute` and `EC2ClientVpnAuthorizationRule`
  - `EC2DhcpOptionsAssociation`, `EC2ElasticIpAssociation` and `EC2TransitGatewayRouteTableAssociation`
  - `EC2EgressOnlyInternetGateway`
  - `EC2Image`, which doesn't reboot the instance unless you set `NoReboot: false`
  - `EC2VerifiedAccessInstance` and `EC2VerifiedAccessGroup`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.

- 58639d2: Add 9 AWS resources. All are **Untested**: they only follow AWS's documentation, and deploy refuses to replace them. None has a Blood version.

  - ECR: `ECRPullThroughCacheRule` and `ECRRepositoryCreationTemplate` from `@notation/aws/resources/ecr`
  - DynamoDB: `DynamoDBResourcePolicy`, `DynamoDBKinesisStreamingDestination`, `DynamoDBContributorInsights` and `DynamoDBGlobalTable` in `dynamodb` from `@notation/aws/resources`
  - CloudWatch Logs: `CloudWatchLogsDelivery`, `CloudWatchLogsDeliveryDestinationPolicy` and `CloudWatchLogsDestination` in `cloudwatchLogs` from `@notation/aws/resources`

  `DynamoDBGlobalTable` manages global tables of the legacy version 2017.11.29. It adds replicas but never removes one. You can drop a region from your code after you remove its replica yourself. It can't delete a global table that still has replicas.

- 77f9ee1: Add Amazon ECS as an optional service. Install `@notation/blueprints-aws-ecs` and import `ECSTaskDefinition` and `ECSService` from `@notation/aws/resources/ecs`. Deploy registers a new revision when a task definition changes, and moves the service to it.

  Set environment variables and log options on the containers of `ECSTaskDefinition` and `ECSDaemonTaskDefinition`, and refer to values in Secrets Manager or SSM with `secrets` and `secretOptions`. State contains a hash in place of each environment variable and log option that can be a secret, plans and errors hide them, and a changed value registers a new revision of an `ECSTaskDefinition`. Other fields, such as `command`, are stored as plain text, also when their value is a secret of another resource. Use `secrets` for a password or a token. The `driverOpts` of a Docker volume are refused, because Notation would store their secrets in its state.

  `ECSService` also sets up Service Connect, an EBS volume for each task, VPC Lattice target groups and the resolution of metrics. ECS doesn't return these settings, so deploy can't notice a change made outside Notation. The log options of Service Connect can only be those of the `awslogs` driver, because others can be secrets. `ECSService` doesn't manage gateway connectors.

  The same path also exports:

  - `ECSCluster` creates a cluster with its capacity providers and defaults
  - `ECSGateway` creates a public or private gateway in the subnets that you choose

  `ECSDaemonTaskDefinition` and `ECSGateway` are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them

  None of these has a Blood version.

- e53ce10: Add Amazon EFS, EKS and GuardDuty as optional services. Install the package of the service, such as `@notation/blueprints-aws-efs`, and import the classes from its path:

  - `@notation/aws/resources/efs`: `EFSFileSystem`, `EFSAccessPoint`, `EFSMountTarget` and `EFSReplicationConfiguration`
  - `@notation/aws/resources/eks`: `EKSAccessEntry`, `EKSAddon`, `EKSFargateProfile` and `EKSCertificateAuthority`
  - `@notation/aws/resources/guardduty`: `GuardDutyCustomDetectionRuleAssociation`, `GuardDutyCustomDetectionRuleOrgConfiguration` and `GuardDutyPublishingDestination`

  All of them except `EFSFileSystem` and `EFSAccessPoint` are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of the resources has a Blood version.

- c4578f2: Add Kubernetes clusters and node-based caches to the optional services EKS and ElastiCache:

  - `EKSCluster` from `@notation/aws/resources/eks`
  - `ElastiCacheReplicationGroup`, `ElastiCacheCacheCluster` and `ElastiCacheCacheParameterGroup` from `@notation/aws/resources/elasticache`

  Deploy never takes over an existing one, and refuses changes that could lose data. It takes the AUTH token of a replication group only from a credential source, so that the token doesn't get into the state. All but `ElastiCacheCacheParameterGroup` are **Untested**, and deploy refuses to replace them. None of them has a Blood version.

- c7c77d1: Add seven resources to the optional services EKS, ElastiCache and EFS:

  - `EKSNodegroup` and `EKSIdentityProviderConfig` from `@notation/aws/resources/eks`
  - `ElastiCacheUser` and `ElastiCacheUserGroup` from `@notation/aws/resources/elasticache`
  - `EFSFileSystemPolicy`, `EFSLifecycleConfiguration` and `EFSBackupPolicy` from `@notation/aws/resources/efs`

  They are all **Untested**, and deploy refuses to replace them. Deploy never takes over an existing one, and refuses to remove nodes that something else added to a node group. It takes the passwords of a user only from credential sources, so that they don't get into the state. None of them has a Blood version.

- cea71e6: Add 26 AWS resources. All are Untested, so plan and deploy refuse to replace them, and none has a Blood version.

  - Amazon FSx: `FSxBackup`, `FSxSnapshot`, `FSxDataRepositoryAssociation` and `FSxS3AccessPointAttachment`
  - Clean Rooms: `CleanRoomsMembership`, `CleanRoomsConfiguredTableAnalysisRule`, `CleanRoomsConfiguredTableAssociationAnalysisRule`, `CleanRoomsIntermediateTableAnalysisRule` and `CleanRoomsPrivacyBudgetTemplate`
  - CloudWatch Application Insights: `ApplicationInsightsApplication`, `ApplicationInsightsComponent`, `ApplicationInsightsLogPattern` and `ApplicationInsightsWorkload`
  - Managed Service for Prometheus: `AMPRuleGroupsNamespace`, `AMPLoggingConfiguration` and `AMPQueryLoggingConfiguration`
  - Timestream for InfluxDB: `TimestreamInfluxDBDbInstance`, `TimestreamInfluxDBDbCluster` and `TimestreamInfluxDBDbBackup`
  - IAM Identity Center: `IAMIdentityCenterApplicationAssignment`, `IAMIdentityCenterAWSManagedPolicyAttachment`, `IAMIdentityCenterCustomerManagedPolicyAttachment` and `IAMIdentityCenterInstanceAccessControlAttributeConfiguration`
  - Route 53 Recovery Readiness: `Route53RecoveryReadinessCell`, `Route53RecoveryReadinessRecoveryGroup` and `Route53RecoveryReadinessReadinessCheck`

  All these services are optional. Install the package of the service, such as `@notation/blueprints-aws-fsx`, and import the classes from its path, such as `@notation/aws/resources/fsx`.

- 1154916: Add 4 optional AWS services. Install the blueprint package of a service, such as `@notation/blueprints-aws-gamelift`, and import its classes from the path of the service, such as `@notation/aws/resources/gamelift`:

  - `gamelift`: `GameLiftMatchmakingRuleSet`, `GameLiftMatchmakingConfiguration`, `GameLiftGameServerGroup`, `GameLiftLocation` and `GameLiftVpcPeeringAuthorization`
  - `transfer`: `TransferFamilyProfile`, `TransferFamilyAgreement` and `TransferFamilyWorkflow`
  - `pinpoint-sms-voice-v2`: `EndUserMessagingOptOutList`, `EndUserMessagingPool`, `EndUserMessagingProtectConfiguration`, `EndUserMessagingRcsAgent` and `EndUserMessagingRegistration`
  - `imagebuilder`: `ImageBuilderComponent`, `ImageBuilderImageRecipe`, `ImageBuilderContainerRecipe`, `ImageBuilderInfrastructureConfiguration`, `ImageBuilderImagePipeline` and `ImageBuilderWorkflow`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.

- d14decd: Add 10 AWS resources. All are **Untested**, and none has a Blood version.

  - Glue: `GlueTable`, `GlueConnection`, `GlueClassifier`, `GlueRegistry`, `GlueSchema` and `GlueResourcePolicy`
  - Athena: `AthenaDataCatalog`
  - Transfer Family: `TransferFamilyUser`, `TransferFamilySshPublicKey` and `TransferFamilyWebApp`

  Deploy refuses to replace them. A password of a Glue connection must come from a credential source or AWS Secrets Manager, and never gets into the state.

- 116ae81: Add AWS Glue as an optional service. Install `@notation/blueprints-aws-glue` and import its 21 classes from `@notation/aws/resources/glue`:

  - Data Catalog: `GlueDatabase`, `GluePartition`, `GluePartitionIndex`, `GlueUserDefinedFunction`, `GlueTableOptimizer` and `GlueColumnStatisticsTaskSettings`
  - Jobs: `GlueCrawler`, `GlueJob`, `GlueTrigger`, `GlueWorkflow`, `GlueBlueprint`, `GlueSecurityConfiguration` and `GlueUsageProfile`
  - Data quality and detection: `GlueDataQualityRuleset`, `GlueDataQualityEvaluationConfig`, `GlueCustomEntityType` and `GlueMLTransform`
  - Glossaries: `GlueGlossary` and `GlueGlossaryTerm`
  - Zero-ETL integrations: `GlueIntegrationResourceProperty` and `GlueIntegrationTableProperties`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They don't manage tags. Connections aren't included, because Notation would store their passwords in its state. They have no Blood version.

- a7f5708: Add 11 AWS resources. All are Untested, so plan and deploy refuse to replace them, and none has a Blood version.

  - IAM: `IAMAccountAlias`, `IAMAccountPasswordPolicy`, `IAMOutboundWebIdentityFederation`, `IAMSSHPublicKey` and `IAMSigningCertificate`
  - GuardDuty: `GuardDutyOrganizationAdminAccount`, `GuardDutyOrganizationConfiguration` and `GuardDutyMember`
  - Macie: `Macie2Account`, `Macie2ClassificationJob` and `Macie2CustomDataIdentifier`

  An AWS account has only one of some of these, such as the alias, the password policy and Macie in a region. Deploy fails if the account already has one, and doesn't take it over.

  Removing `Macie2Account` deletes all findings, jobs and settings of Macie in the region. Deploy pauses Macie only with `CancelJobs: true`, because this cancels all its jobs for good.

  GuardDuty and Macie are optional. Install the package of the service, such as `@notation/blueprints-aws-macie2`, and import the classes from its path, such as `@notation/aws/resources/macie2`.

- c78cae0: Mark 9 IAM resources as tested, because their live tests now pass: `IAMUserPolicyAttachment`, `IAMGroupPolicyAttachment`, `IAMGroupMembership`, `IAMPolicyVersion`, `IAMAccessKey`, `IAMSSHPublicKey`, `IAMOpenIdConnectProvider`, `IAMSamlProvider` and `IAMServiceLinkedRole`. The IAM page says what the tests cover.

  - Deploy still refuses to replace them, because users, apps or AWS services would lose access. The error now says what to do instead. To replace one anyway, pass `--override-loss-protection` with `--replace`.
  - Deploy now replaces an `IAMPolicyVersion` whose document or policy changes. IAM refuses to delete the default version, so nobody loses access.
  - A destroy of an `IAMServiceLinkedRole` could fail with "Cannot find deletion status for given id", because IAM can take a moment to find the deletion that it started. Deploy now waits for it.

- 7218d2b: Add `iam.IAMRole` from `@notation/aws/resources`, a role with a trust policy, a permissions boundary, session limits and tags. It doesn't manage the policies of the role, and it has no Blood version.
- 277534b: Add seven AWS resources:

  - `IAMUser`, `IAMUserPolicy`, `IAMRolePolicy` and `IAMAccessKey` in `iam` of `@notation/aws/resources`. The secret of an access key is a credential, which state never stores. Store it with another resource in the deploy that creates the key.
  - `LambdaVersion` and `LambdaLayerVersion` in `lambda` of `@notation/aws/resources`.
  - `SecretsManagerResourcePolicy` in `@notation/aws/resources/secrets-manager`.

  `IAMAccessKey` and `SecretsManagerResourcePolicy` are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of the seven has a Blood version.

- a7b285b: Add IAM policies, groups and identity providers. Import `iam` from `@notation/aws/resources`, and use `iam.IAMPolicy`, `iam.IAMPolicyVersion`, `iam.IAMGroup`, `iam.IAMGroupPolicy`, `iam.IAMInstanceProfile`, `iam.IAMOpenIdConnectProvider` and `iam.IAMSamlProvider`. The policy version and the two identity providers are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
- c60a138: Add 11 AWS resources. Those of Athena and Backup are **Untested**, and none of the 11 has a Blood version.

  - Cognito user pools: `CognitoUser`, `CognitoGroupMembership` and `CognitoManagedLoginBranding`
  - Cognito identity pools: `CognitoIdentityPool` and `CognitoIdentityPoolRoles`. Install `@notation/blueprints-aws-cognito-identity`, and import them from `@notation/aws/resources/cognito-identity`
  - Athena: `AthenaWorkGroup` and `AthenaCapacityReservation`
  - Backup: `BackupVault`, `BackupVaultAccessPolicy`, `BackupVaultLockConfiguration` and `BackupVaultNotifications`

  Deploy refuses to replace them. It makes a lock that nobody can remove only when you set `AcceptPermanentLock: true`.

- 177cb93: Add 23 optional AWS resources. Install the package of each service that you use, and import its classes from `@notation/aws/resources/<service>`:

  - AWS IoT Wireless (`iot-wireless`): `IoTWirelessDeviceProfile`, `IoTWirelessServiceProfile`, `IoTWirelessMulticastGroup`, `IoTWirelessFuotaTask` and `IoTWirelessWirelessGatewayTaskDefinition`
  - AWS IoT Core (`iot`): `IoTPolicyAttachment`, `IoTThingGroupMembership`, `IoTDomainConfiguration` and `IoTSecurityProfile`
  - AWS IoT SiteWise (`iotsitewise`): `IoTSiteWiseGateway`, `IoTSiteWiseComputationModel`, `IoTSiteWiseProject`, `IoTSiteWiseDashboard` and `IoTSiteWiseApplication`
  - Oracle Database@AWS (`odb`), a new service: `OdbAutonomousDatabase`, `OdbAutonomousDatabaseBackup`, `OdbCloudExadataInfrastructure`, `OdbCloudAutonomousVmCluster` and `OdbExascaleDbStorageVault`
  - AWS HealthOmics (`omics`): `OmicsReferenceStore`, `OmicsSequenceStore`, `OmicsRunGroup` and `OmicsRunCache`

  They are all **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- 8e62b7d: Add 25 AWS resources. All are Untested, so plan and deploy refuse to replace them, and none has a Blood version.

  - End User Messaging SMS: `EndUserMessagingPhoneNumber`, `EndUserMessagingKeyword`, `EndUserMessagingOptedOutNumber`, `EndUserMessagingProtectConfigurationNumberOverride` and `EndUserMessagingNotifyConfiguration`
  - Amazon Q in Connect: `QConnectAssistant`, `QConnectAIPrompt`, `QConnectAIGuardrail`, `QConnectAIAgent` and `QConnectQuickResponse`
  - Amazon FSx: `FSxStorageVirtualMachine`, `FSxSnapshotPolicy`, `FSxSnapmirrorPolicy`, `FSxClusterPeer` and `FSxStorageVirtualMachinePeer`
  - IVS Real-Time Streaming: `IVSRealTimeStage`, `IVSRealTimeIngestConfiguration`, `IVSRealTimeStorageConfiguration` and `IVSRealTimeEncoderConfiguration`
  - Amazon Lex: `AmazonLexV2Bot`, `AmazonLexV2BotAlias` and `AmazonLexV2Intent`
  - License Manager: `LicenseManagerAssetRuleset`, `LicenseManagerAssetGroup` and `LicenseManagerReportGenerator`

  All these services are optional. Install the package of the service, such as `@notation/blueprints-aws-ivs-realtime`, and import the classes from its path, such as `@notation/aws/resources/ivs-realtime`.

- 8a6d20f: Add Untested resources for access to a data lake, for Cassandra tables, and for the replication between Kafka clusters. Install the Blueprints package of each service that you use, such as `@notation/blueprints-aws-keyspaces`, and import the classes from its path, such as `@notation/aws/resources/keyspaces`:

  - `lakeformation`: `LakeFormationDataLakeSettings`, `LakeFormationPermissionGrant`, `LakeFormationDataCellsFilter`, `LakeFormationLFTag` and `LakeFormationLFTagAssignment`
  - `keyspaces`: `KeyspacesKeyspace` and `KeyspacesTable`
  - `kafka`: `KafkaReplicator`

  They only follow AWS's documentation, and deploy refuses to replace them. Deploy refuses to delete a keyspace that has tables, and to remove a data lake administrator that it didn't add. They have no Blood version.

- fb89a73: Add nine AWS resources. They are untested, so deploy refuses to replace them.

  - From `@notation/aws/resources`: `lambda.LambdaAlias`, `lambda.LambdaFunctionUrl`, `lambda.LambdaCodeSigningConfig`, `lambda.LambdaCapacityProvider`, `eventBridge.EventBridgeArchive`, `eventBridge.EventBridgeEndpoint`, `cloudwatchLogs.CloudWatchLogsLogStream` and `iam.IAMWorkloadIdentityProvider`
  - From `@notation/aws/resources/cloudwatch`, with the package `@notation/blueprints-aws-cloudwatch`: `CloudWatchResourceMetricsConfiguration`

  None of them has a Blood version.

- 3ff1a6f: Add ten resources. All are **Untested**, and none has a Blood version. They only follow AWS's documentation, and deploy refuses to replace them.

  - `lambda` in `@notation/aws/resources`: `LambdaFunctionEventInvokeConfig`, `LambdaProvisionedConcurrencyConfig`, `LambdaResourcePolicy` and `LambdaLayerVersionPermission`
  - `iam` in `@notation/aws/resources`: `IAMUserPolicyAttachment`, `IAMGroupPolicyAttachment`, `IAMGroupMembership` and `IAMServiceLinkedRole`
  - `@notation/aws/resources/secrets-manager`: `SecretsManagerSecretVersion` and `SecretsManagerRotation`

  Deploy refuses a policy, a value, a rotation or an attachment that already exists. `SecretsManagerSecretVersion` takes only a credential, and never replaces a value that a rotation or another tool wrote. `SecretsManagerRotation` sets the schedule without rotating the secret at once.

- 5e5594e: Mark `LambdaAlias`, `LambdaFunctionUrl`, `LambdaFunctionEventInvokeConfig`, `LambdaCodeSigningConfig`, `LambdaLayerVersionPermission` and `LambdaResourcePolicy` as tested, because their live tests now pass. The Lambda page says what the tests cover.

  - Deploy can now create a `LambdaFunctionEventInvokeConfig` that sets nothing, and remove its last setting. Lambda refuses a request without any setting, so deploy sends the defaults.
  - Deploy refuses to replace any of them except `LambdaCodeSigningConfig`, because that would cut off callers, lose events or take access away. The error says what to do instead.
  - The page said that Lambda refuses a resource policy that gives access to everyone. Lambda accepts it.

- 919feb6: Add 12 optional AWS resources. Install the package of each service that you use, and import its classes from `@notation/aws/resources/<service>`:

  - Amazon VPC Lattice (`vpc-lattice`): `VPCLatticeServiceNetwork`, `VPCLatticeService`, `VPCLatticeListener`, `VPCLatticeRule`, `VPCLatticeTargetGroup` for Lambda functions, `VPCLatticeResourceGateway`, `VPCLatticeResourceConfiguration` and `VPCLatticeDomainVerification`
  - AWS Network Firewall (`network-firewall`): `NetworkFirewallFirewallPolicy`, `NetworkFirewallFirewallPolicyV2`, `NetworkFirewallTLSInspectionConfiguration` and `NetworkFirewallContainerAssociation`

  They are all **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- a0b2788: Add resources for five optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-lightsail`, and import its classes from `@notation/aws/resources/<service>`:

  - `lightsail`: `LightsailBucket`, `LightsailCertificate`, `LightsailContactMethod`, `LightsailDiskSnapshot`, `LightsailDomain`, `LightsailInstanceSnapshot`, `LightsailLoadBalancerTlsCertificate`, `LightsailRelationalDatabase` and `LightsailRelationalDatabaseSnapshot`
  - `apprunner`: `AppRunnerAutoScalingConfiguration` and `AppRunnerObservabilityConfiguration`
  - `elastic-beanstalk`: `ElasticBeanstalkApplication` and `ElasticBeanstalkApplicationVersion`
  - `workspaces`: `WorkSpacesAccountLink`
  - `elastic-load-balancing`: `ElasticLoadBalancingPolicy`

  These resources are untested, so deploy refuses to replace them. None of them has a Blood version.

- 4fe729a: Add `ElasticLoadBalancingV2LoadBalancer`, `ElasticLoadBalancingV2ListenerRule` and `ElasticLoadBalancingV2ListenerCertificate`, which are untested. Target groups and listeners now take `Attributes`, such as the deregistration delay and stickiness. Listeners and rules can sign users in with OpenID Connect, with the client secret as a credential in `OidcClientSecret`. None of them has a Blood version.
- 52c3a7e: Add 28 resources of 7 optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-apprunner`, and import its classes from the path of the service, such as `@notation/aws/resources/apprunner`:

  - `apprunner`: `AppRunnerCustomDomain`, `AppRunnerService` and `AppRunnerVpcConnector`
  - `b2bi`: `B2BDataInterchangeCapability`, `B2BDataInterchangePartnership` and `B2BDataInterchangeProfile`
  - `chatbot`: `ChatbotChimeWebhookConfiguration`, `ChatbotCustomAction`, `ChatbotMicrosoftTeamsChannelConfiguration` and `ChatbotSlackChannelConfiguration`
  - `deadline`: `DeadlineCloudFarm`, `DeadlineCloudFleet`, `DeadlineCloudLimit` and `DeadlineCloudMonitor`
  - `direct-connect`: `DirectConnectGateway`, `DirectConnectInterconnect`, `DirectConnectLag` and `DirectConnectResiliencyGroup`
  - `location`: `LocationGeofenceCollection`, `LocationPlaceIndex`, `LocationRouteCalculator`, `LocationTracker` and `LocationTrackerConsumer`
  - `resiliencehubv2`: `ResilienceHubV2Policy`, `ResilienceHubV2Service`, `ResilienceHubV2ServiceFunction`, `ResilienceHubV2System` and `ResilienceHubV2UserJourney`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- b9d6eef: Add 26 AWS resources. All are Untested, so plan and deploy refuse to replace them, and none has a Blood version.

  - DevOps Agent: `DevOpsAgentTrigger`
  - IoT Wireless: `IoTWirelessDestination` and `IoTWirelessWirelessGatewayTask`
  - MediaLive: `MediaLiveInputSecurityGroup` and `MediaLiveMultiplexProgram`
  - MediaPackage v1: `MediaPackageChannel` and `MediaPackageOriginEndpoint`
  - MediaPackage v2: `MediaPackageV2ChannelGroup`, `MediaPackageV2Channel` and `MediaPackageV2OriginEndpoint`
  - Observability Admin: `ObservabilityAdminDatasetIntegration`
  - Organizations: `OrganizationsOrganizationalUnit` and `OrganizationsPolicy`
  - Private CA Connector for Active Directory: `PCAConnectorADServicePrincipalName` and `PCAConnectorADTemplateGroupAccessControlEntry`
  - Private CA Connector for SCEP: `PCAConnectorSCEPConnector` and `PCAConnectorSCEPChallenge`
  - Service Catalog: `ServiceCatalogConstraint`, `ServiceCatalogTagOption`, `ServiceCatalogBudgetAssociation`, `ServiceCatalogPortfolioPrincipalAssociation` and `ServiceCatalogServiceActionAssociation`
  - Timestream: `TimestreamWriteDatabase` and `TimestreamWriteTable`
  - Verified Permissions: `VerifiedPermissionsPolicyStore` and `VerifiedPermissionsIdentitySource`

  All services are optional. Install the package of the service, such as `@notation/blueprints-aws-organizations`, and import the classes from its path, such as `@notation/aws/resources/organizations`.

- 1fc4022: Add 24 resources of six optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-mediatailor`, and import its classes from the path of the service, such as `@notation/aws/resources/mediatailor`:

  - `mediatailor`: `MediaTailorSourceLocation`, `MediaTailorVodSource`, `MediaTailorLiveSource`, `MediaTailorChannel` and `MediaTailorPrefetchSchedule`
  - `appstream`: `AppStreamStack`, `AppStreamStackTheme`, `AppStreamEntitlement`, `AppStreamUser`, `AppStreamApplicationFleetAssociation` and `AppStreamAppBlockBuilderAppBlockAssociation`
  - `ses`: `SESReceiptRule`, `SESReceiptFilter`, `SESEmailTemplate` and `SESCustomVerificationEmailTemplate`
  - `securityhub`: `SecurityHubAggregatorV2` and `SecurityHubFindingAggregator`
  - `securityagent`: `SecurityAgentApplication`, `SecurityAgentMembership`, `SecurityAgentCodeReview` and `SecurityAgentThreatModel`
  - `iottwinmaker`: `IoTTwinMakerWorkspace`, `IoTTwinMakerScene` and `IoTTwinMakerSyncJob`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- e9b931a: Add Untested resources for four optional AWS services. Install the Blueprints package of each service that you use, such as `@notation/blueprints-aws-kafka`, and import the classes from its path, such as `@notation/aws/resources/kafka`:

  - `kafka`: `KafkaCluster`, `KafkaClusterPolicy`, `KafkaScramSecretAssociation` and `KafkaTopic`
  - `emr`: `EMRCluster`, `EMRManagedScalingPolicy` and `EMRSecurityConfiguration`
  - `memorydb`: `MemoryDBParameterGroup`
  - `dax`: `DAXCluster`

  They only follow AWS's documentation, and deploy refuses to replace them. `EMRCluster` takes no steps, configurations or arguments, because they can hold secrets. They have no Blood version.

- ff7bfeb: Add 10 AWS resources. All are Untested, so plan and deploy refuse to replace them, and none has a Blood version.

  - Network Firewall: `NetworkFirewallFirewall`, `NetworkFirewallRuleGroup`, `NetworkFirewallLoggingConfiguration` and `NetworkFirewallResourcePolicy`
  - AWS WAF: `WAFV2RuleGroup`, `WAFV2LoggingConfiguration` and `WAFV2PermissionPolicy`
  - Amazon FSx: `FSxFileSystem`, `FSxVolume` and `FSxFileSystemAlias`

  Destroying a file system or a volume deletes its files. Both need `SkipFinalBackup`, which says whether AWS makes a last backup first. Deploy lowers the `AutomaticBackupRetentionDays` of a file system only with `DeleteOlderBackups: true`, because this can delete automatic backups.

  All three services are optional. Install the package of the service, such as `@notation/blueprints-aws-fsx`, and import the classes from its path, such as `@notation/aws/resources/fsx`.

- 4d23f11: Add 25 optional AWS resources. Install the package of each service that you use, and import its classes from `@notation/aws/resources/<service>`:

  - AWS Network Security Manager (`network-security-manager`), a new service: `NetworkSecurityManagerTemplate`, `NetworkSecurityManagerScope` and `NetworkSecurityManagerDeployment`
  - Route 53 Recovery Control Config (`route53-recovery-control-config`), a new service: `Route53ApplicationRecoveryControllerCluster`, `Route53ApplicationRecoveryControllerControlPanel` and `Route53ApplicationRecoveryControllerRoutingControl`
  - Route 53 Global Resolver (`route53globalresolver`), a new service: `Route53GlobalResolverGlobalResolver`, `Route53GlobalResolverDNSView`, `Route53GlobalResolverAccessSource` and `Route53GlobalResolverAccessToken`
  - AWS Security Agent (`securityagent`): `SecurityAgentAgentSpace` and `SecurityAgentSecurityRequirementPack`
  - Incident Manager contacts (`ssm-contacts`), a new service: `SystemsManagerIncidentManagerContactsContactChannel`, `SystemsManagerIncidentManagerContactsRotation` and `SystemsManagerIncidentManagerContactsRotationOverride`
  - AWS Storage Gateway (`storage-gateway`): `StorageGatewayChapCredentials`, `StorageGatewayFileSystemAssociation` and `StorageGatewayTapePool`
  - AWS Transfer Family (`transfer`): `TransferFamilyCertificate`, `TransferFamilyConnector` and `TransferFamilyHostKey`
  - Amazon Managed Service for Prometheus (`amp`): `AMPWorkspace` and `AMPAnomalyDetector`
  - Amazon AppStream 2.0 (`appstream`): `AppStreamStackFleetAssociation` and `AppStreamImagePermission`

  They are all **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- fcef996: Add six optional AWS services. Install the blueprint package of a service, such as `@notation/blueprints-aws-networkmanager`, and import its resources from `@notation/aws/resources/<service>`:

  - `networkmanager`: `NetworkManagerGlobalNetwork`, `NetworkManagerSite`, `NetworkManagerLink`, `NetworkManagerDevice`, `NetworkManagerConnection`, `NetworkManagerCoreNetwork`, `NetworkManagerCoreNetworkPrefixListAssociation`, `NetworkManagerTransitGatewayPeering`, `NetworkManagerConnectPeer`, `NetworkManagerContextStore`, `NetworkManagerSseConnect` and `NetworkManagerSseConnectTransitGatewayAttachment`
  - `global-accelerator`: `GlobalAcceleratorListener`, `GlobalAcceleratorEndpointGroup`, `GlobalAcceleratorCustomRoutingListener` and `GlobalAcceleratorCustomRoutingEndpointGroup`
  - `vpc-lattice`: `VPCLatticeServiceNetworkServiceAssociation`, `VPCLatticeServiceNetworkVpcAssociation`, `VPCLatticeServiceNetworkResourceAssociation` and `VPCLatticeAccessLogSubscription`
  - `network-firewall`: `NetworkFirewallVpcEndpointAssociation`
  - `networkmonitor`: `NetworkMonitorMonitor` and `NetworkMonitorProbe`
  - `oam`: `OAMSink` and `OAMLink`

  All of them are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- b2db673: Add OpenSearch domains and the policies of OpenSearch Serverless to the optional AWS services:

  - `OpenSearchDomain`, `OpenSearchVpcEndpoint` and `OpenSearchPackageAssociation` from `@notation/aws/resources/opensearch`
  - `OpenSearchServerlessAccessPolicy`, `OpenSearchServerlessSecurityPolicy` and `OpenSearchServerlessLifecyclePolicy` from `@notation/aws/resources/opensearchserverless`

  Deploy never takes over an existing one, and refuses changes to a domain that could lose data. It takes the master password of a domain only from a credential source, so that the password doesn't get into the state. All of them are **Untested**, and deploy refuses to replace them. They have no Blood version.

- 795e2d7: Add 9 resources for AWS accounts and who can use them. Install the package of a service, such as `@notation/blueprints-aws-organizations`, and import its classes from the path of the service, such as `@notation/aws/resources/organizations`:

  - `identitystore`: `IdentityStoreUser`
  - `organizations`: `OrganizationsAccount`, `OrganizationsDelegatedAdministrator`, `OrganizationsPolicyAttachment` and `OrganizationsResourcePolicy`
  - `sso-admin`: `IAMIdentityCenterAccountAssignment`, `IAMIdentityCenterPermissionSetInlinePolicy`, `IAMIdentityCenterPermissionSetPermissionsBoundary` and `IAMIdentityCenterTrustedTokenIssuer`

  Notation deletes an `OrganizationsAccount` only after you set `OnDelete` to `"CLOSE"` or `"REMOVE"`. Plans, logs and errors hide the personal data of an `IdentityStoreUser`, but the state stores it as plain text.

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- 6ab2034: Mark the most used resources that AWS charges for as tested, because their live tests now pass: `KMSKey`, `SecretsManagerSecret`, Application Load Balancers with their listeners, rules and certificates, `EC2NatGateway`, `EC2Instance`, `WAFV2WebACL`, `WAFV2WebACLAssociation`, `KinesisStream`, `KinesisStreamConsumer`, `ElastiCacheCacheCluster`, `ElastiCacheReplicationGroup`, `ElastiCacheUser`, `ElastiCacheUserGroup`, `RDSDBInstance`, `RDSDBCluster`, `RDSDBClusterEndpoint`, `RDSDBProxy`, `DocDBCluster`, `DocDBInstance`, `NeptuneDBCluster`, `NeptuneDBInstance`, `MemoryDBCluster`, `DAXCluster`, `OpenSearchDomain`, `EKSCluster`, `EKSNodegroup`, `EKSAddon`, `KafkaCluster`, `KafkaTopic` and `KafkaClusterPolicy`. The pages of the services say what the tests cover.

  The tests found these problems, which are fixed:

  - Each deploy updated a `KMSKey`, because KMS returns the policy with other white space. Each deploy also updated an `RDSDBProxy` whose `Auth` left out `ClientPasswordAuthType`.
  - Deploy couldn't change the `Subnets` of an Application Load Balancer.
  - Deploy couldn't create a `DAXCluster`, `MemoryDBCluster` or `OpenSearchDomain`, because it took AWS's answer that the name doesn't exist yet for a failure. The same problem is fixed for other services whose errors have another HTTP status or name than AWS documents, such as RDS, Neptune and Redshift. Deploy also couldn't create a `SageMakerProcessingJob` or any Transcribe resource, for the same reason. Deploy now also notices if someone deleted an Athena named query, a Batch consumable resource, an EC2 IPAM, an IPAM pool or a VPC endpoint notification, or the Auto Scaling group of a policy or a scheduled action.
  - Deploy couldn't update a `MemoryDBCluster`. MemoryDB refuses several kinds of changes in the same request, so deploy now makes them one after the other. It also notices if someone changed `NumReplicasPerShard`.
  - Deploy gave up before a `KafkaCluster` was ready, which can take more than 30 minutes, and before DAX could use a new IAM role.
  - Deploy couldn't add a replica to an `ElastiCacheReplicationGroup`, or change its tags right after another change.
  - A destroy failed if AWS still kept a security group, subnet or internet gateway in use for a deleted load balancer. It now waits for up to 7 minutes.
  - `DocDBInstance` and `MemoryDBCluster` required settings that AWS doesn't need, such as an SNS topic and a KMS key. They are now optional.

  Deploy refuses to replace an `EC2NatGateway`, `RDSDBProxy`, `RDSDBClusterEndpoint`, `DocDBInstance` or `KinesisStreamConsumer`, because that would cut off what uses it.

- 39268d0: Add 24 AWS resources, which are all **Untested**. None has a Blood version.

  - Personalize: `PersonalizeDatasetGroup`, `PersonalizeSchema`, `PersonalizeDataset`, `PersonalizeEventTracker`, `PersonalizeSolution`, `PersonalizeCampaign`, `PersonalizeRecommender` and `PersonalizeFilter`
  - Q Business: `QBusinessApplication`, `QBusinessIndex`, `QBusinessRetriever`, `QBusinessPlugin`, `QBusinessChatResponseConfiguration`, `QBusinessGroup` and `QBusinessDataAccessor`
  - Route 53 Resolver: `Route53ResolverResolverRuleAssociation` and `Route53ResolverResolverQueryLogConfigAssociation`
  - WorkSpaces: `WorkSpacesWorkspaceImage`, `WorkSpacesWorkspaceBundle`, `WorkSpacesConnectClientAddIn`, `WorkSpacesAgenticContext`, `WorkSpacesAgentEnforcedPolicy`, `WorkSpacesWorkspaceEnforcedPolicy` and `WorkSpacesAgenticPersonaConfiguration`

  The services are optional. Install the package of the service, such as `@notation/blueprints-aws-personalize`, and import the classes from its path, such as `@notation/aws/resources/personalize`.

- b9d79d5: Add EventBridge pipes, CloudFront functions and Firehose delivery streams. None has a Blood version.

  - `CloudFrontFunction` publishes the function after each change. Import it from `@notation/aws/resources/cloudfront`.
  - `EventBridgePipesPipe` connects a queue, a stream or a broker to a target. Deploy refuses to replace it. Import it from `@notation/aws/resources/pipes`.
  - `AmazonDataFirehoseDeliveryStream` is **Untested**. It takes passwords and keys only from Secrets Manager. Import it from `@notation/aws/resources/firehose`.

- baace41: Add more resources of optional AWS services. Install the blueprint package of a service, such as `@notation/blueprints-aws-rolesanywhere`, and import its resources from `@notation/aws/resources/<service>`:

  - `quicksight`: `QuickSightFolder`, `QuickSightDataSet`, `QuickSightTemplate`, `QuickSightTheme` and `QuickSightAgent`
  - `networkmanager`: `NetworkManagerLinkAssociation`, `NetworkManagerTransitGatewayRegistration`, `NetworkManagerCustomerGatewayAssociation`, `NetworkManagerTransitGatewayConnectPeerAssociation`, `NetworkManagerConnectPeerAssociation` and `NetworkManagerAttachmentRoutingPolicyLabel`
  - `direct-connect`: `DirectConnectConnection`
  - `rolesanywhere`: `RolesAnywhereTrustAnchor` and `RolesAnywhereProfile`
  - `identitystore`: `IdentityStoreGroup`

  All of them are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- 379d7d3: Add Amazon QuickSight as an optional AWS service, with the package `@notation/blueprints-aws-quicksight`. Import these classes from `@notation/aws/resources/quicksight`:

  - `QuickSightNamespace`, `QuickSightGroup` and `QuickSightGroupMembership`
  - `QuickSightCustomPermissions`, `QuickSightAccountCustomization`, `QuickSightApprovalPolicy`, `QuickSightDlpSetting` and `QuickSightLimitsProfile`
  - `QuickSightSpace`, `QuickSightRefreshSchedule` and `QuickSightKnowledgeBaseRefreshSchedule`
  - `QuickSightTemplateAlias`, `QuickSightThemeAlias` and `QuickSightVPCConnection`

  They are all Untested, so deploy refuses to replace them. None of them has a Blood version.

- 3fd3265: Add nine resources for RDS, Route 53 and ECS. All are **Untested**, and none has a Blood version. They only follow AWS's documentation, and deploy refuses to replace them. Import the classes from the path of the service:

  - `@notation/aws/resources/rds`: `RDSDBSnapshot`, `RDSDBClusterSnapshot`, `RDSDBProxyTarget` and `RDSDBProxyTargetGroup`
  - `@notation/aws/resources/route53`: `AmazonRoute53KeySigningKey`, `AmazonRoute53DNSSEC` and `AmazonRoute53CidrCollection`
  - `@notation/aws/resources/ecs`: `ECSCapacityProvider` and `ECSTaskSet`

  Deploy and destroy delete a snapshot only if `AllowDeletion` is `true`. They refuse to delete the DNSSEC signing of a zone until you turned it off, and a task set until you scaled it to 0.

- 514fce7: Add ten resources for Redshift, AppSync and SES. All are **Untested**, and none has a Blood version. They only follow AWS's documentation, and deploy refuses to replace them. Import the classes from the path of the service:

  - `@notation/aws/resources/redshift`: `RedshiftClusterParameterGroup`, `RedshiftClusterSnapshot`, `RedshiftLogging` and `RedshiftSnapshotCopyConfiguration`
  - `@notation/aws/resources/appsync`: `AppSyncGraphqlSchema`, `AppSyncAccessKey`, `AppSyncDomainNameApiAssociation` and `AppSyncSourceApiAssociation`
  - `@notation/aws/resources/sesv2`: `SESv2ConfigurationSet` and `SESv2SuppressedDestination`

  Deploy and destroy delete a Redshift snapshot only if `AllowDeletion` is `true`. `AppSyncAccessKey` makes an API key. The key is a credential for other resources, and the state has only its hash.

- ccf1e62: Add Amazon Redshift and Redshift Serverless as optional services. All the resources are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

  - Install `@notation/blueprints-aws-redshift` and import from `@notation/aws/resources/redshift`: `RedshiftAuthenticationProfile`, `RedshiftClusterSecurityGroup`, `RedshiftClusterSubnetGroup`, `RedshiftEndpointAccess`, `RedshiftEndpointAuthorization`, `RedshiftEventSubscription`, `RedshiftHsmClientCertificate`, `RedshiftIdcApplication`, `RedshiftIntegration`, `RedshiftQev2IdcApplication`, `RedshiftScheduledAction`, `RedshiftSnapshotCopyGrant`, `RedshiftSnapshotSchedule` and `RedshiftUsageLimit`
  - Install `@notation/blueprints-aws-redshift-serverless` and import from `@notation/aws/resources/redshift-serverless`: `RedshiftServerlessCustomDomainAssociation`, `RedshiftServerlessEndpointAccess`, `RedshiftServerlessScheduledAction`, `RedshiftServerlessSnapshot` and `RedshiftServerlessUsageLimit`

- d25d68b: Add 10 AWS resources. All are **Untested**: they only follow AWS's documentation, and deploy refuses to replace them. None has a Blood version.

  - ECR: `ECRRegistryPolicy`, `ECRRegistryScanningConfiguration` and `ECRReplicationConfiguration` from `@notation/aws/resources/ecr`
  - CloudWatch: `CloudWatchDashboard` and `CloudWatchInsightRule` from `@notation/aws/resources/cloudwatch`
  - CloudFront: `CloudFrontKeyValueStore` from `@notation/aws/resources/cloudfront`
  - AWS Config: `AWSConfigOrganizationConfigRule`, `AWSConfigOrganizationConformancePack`, `AWSConfigRetentionConfiguration` and `AWSConfigStoredQuery` from `@notation/aws/resources/config-service`

  An account has the three ECR settings and the retention of AWS Config only once in each region. Deploy refuses an account that already has the setting. A lower `RetentionPeriodInDays` deletes the older history of AWS Config. Deploy therefore refuses to lower it, or to create the setting with fewer than 2557 days, unless you also set `DeleteOlderHistory: true`.

- 20fb05e: Add 11 more Route 53 Resolver classes to `@notation/aws/resources/route53resolver`:

  - DNS Firewall: `Route53ResolverFirewallDomainList`, `Route53ResolverFirewallRuleGroup`, `Route53ResolverFirewallRule` and `Route53ResolverFirewallRuleGroupAssociation`
  - Settings of a VPC: `Route53ResolverFirewallConfig`, `Route53ResolverResolverConfig` and `Route53ResolverResolverDnssecConfig`
  - Endpoints: `Route53ResolverResolverEndpoint`
  - Sharing with other accounts: `Route53ResolverFirewallRuleGroupPolicy`, `Route53ResolverResolverRulePolicy` and `Route53ResolverResolverQueryLogConfigPolicy`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.

  AWS has no call that deletes a sharing policy, so destroy fails until you stop the sharing in AWS. Deploy refuses a VPC setting that someone else has already changed.

- 0b58154: Add Amazon Route 53 as an optional service, with the package `@notation/blueprints-aws-route53`. Import `AmazonRoute53HostedZone`, `AmazonRoute53ResourceRecordSet`, `AmazonRoute53HealthCheck` and `AmazonRoute53QueryLoggingConfig` from `@notation/aws/resources/route53`. They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. Deploy never takes over an existing resource. They have no Blood version.
- 77eb152: Add three settings of S3 buckets to `s3` in `@notation/aws/resources`:

  - `s3.BucketCors` manages the CORS rules.
  - `s3.BucketLifecycleConfiguration` manages the rules that expire objects or move them to another storage class. S3 also applies them to the objects that are already in the bucket.
  - `s3.BucketWebsite` manages static website hosting.

  Deploy refuses a bucket that already has the setting. None of them has a Blood version.

- 84c5d40: Mark seven settings of S3 buckets as tested, because their live tests now pass: `BucketNotificationConfiguration`, `BucketLogging`, `BucketReplicationConfiguration`, `BucketIntelligentTieringConfiguration`, `BucketInventoryConfiguration`, `BucketAnalyticsConfiguration` and `BucketRequestPayment`. The S3 page says what the tests cover. They have no Blood version.

  - Deploy can now replace a `BucketIntelligentTieringConfiguration` or a `BucketInventoryConfiguration`, for example if you change its `Id`.
  - Deploy still refuses to replace the other five, because events, log lines, copies or the analysis would be lost, or someone else would pay for the requests.
  - `BucketObjectLockConfiguration` and `BucketAccelerateConfiguration` stay **Untested**. A live test turns Object Lock on for a bucket, but sets no default retention.

- a882e3d: Add 10 resources of S3, SNS, EventBridge and SES.

  From `@notation/aws/resources`:

  - `s3.BucketNotificationConfiguration`, `s3.BucketLogging`, `s3.BucketObjectLockConfiguration`, `s3.BucketAccelerateConfiguration` and `s3.BucketRequestPayment`
  - `sns.TopicPermission` and `sns.PlatformApplication`
  - `eventBridge.EventBridgeApiDestination`

  From `@notation/aws/resources/sesv2`, after you install `@notation/blueprints-aws-sesv2`:

  - `SESv2EmailIdentity` and `SESv2EmailIdentityPolicy`

  They are **Untested**. They only follow their blueprints, and deploy refuses to replace them. They have no Blood version. The credentials of a platform application and the private DKIM key of an email identity must be credentials, because the state would store plain text.

- 44fa0ea: Add 11 more Amazon SageMaker AI classes to `@notation/aws/resources/sagemaker`:

  - Hosting: `SageMakerEndpoint` and `SageMakerEndpointConfig`
  - Studio: `SageMakerDomain`, `SageMakerSpace`, `SageMakerApp` and `SageMakerAppImageConfig`
  - Notebooks: `SageMakerNotebookInstance` and `SageMakerCodeRepository`
  - Features, models and review: `SageMakerFeatureGroup`, `SageMakerModelPackageGroup` and `SageMakerWorkteam`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.

- 3493546: Add 9 more Amazon SageMaker AI classes to `@notation/aws/resources/sagemaker`:

  - Experiments: `SageMakerTrial` and `SageMakerTrialComponent`
  - Processing and Studio: `SageMakerProcessingJob`, `SageMakerUserProfile` and `SageMakerStudioLifecycleConfig`
  - Monitoring: `SageMakerMonitoringSchedule`, `SageMakerModelMonitorConfig`, `SageMakerModelQualityJobDefinition` and `SageMakerModelExplainabilityJobDefinition`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.

- 47151cc: Add Amazon SageMaker AI as an optional service. Install `@notation/blueprints-aws-sagemaker` and import its 14 classes from `@notation/aws/resources/sagemaker`:

  - Lineage and experiments: `SageMakerAction`, `SageMakerContext` and `SageMakerExperiment`
  - Training and images: `SageMakerHyperParameterTuningJob`, `SageMakerImage`, `SageMakerHub` and `SageMakerAiWorkloadConfig`
  - Review and monitoring: `SageMakerHumanTaskUi`, `SageMakerFlowDefinition`, `SageMakerDataQualityJobDefinition` and `SageMakerModelBiasJobDefinition`
  - Inference and tracking: `SageMakerInferenceExperiment`, `SageMakerInferenceRouter` and `SageMakerMlflowTrackingServer`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.

- 567ba94: Add 21 AWS resources.

  Five more settings of an S3 bucket, in `s3` of `@notation/aws/resources`: `BucketReplicationConfiguration`, `BucketIntelligentTieringConfiguration`, `BucketInventoryConfiguration`, `BucketAnalyticsConfiguration` and `BucketMetricsConfiguration`.

  Resources of optional services. Install the package of a service, such as `@notation/blueprints-aws-dsql`, and import its classes from `@notation/aws/resources/<service>`:

  - `auto-scaling`: `AutoScalingScalingPolicy`, `AutoScalingScheduledAction`, `AutoScalingLifecycleHook` and `AutoScalingNotificationConfiguration`
  - `application-auto-scaling`: `ApplicationAutoScalingScalableTarget` and `ApplicationAutoScalingScheduledAction`
  - `docdb`: `DocDBCluster` and `DocDBEventSubscription`
  - `dsql`: `DSQLCluster` and `DSQLStream`
  - `memorydb`: `MemoryDBACL`
  - `neptune`: `NeptuneEventSubscription`
  - `opensearch`: `OpenSearchInboundConnection`
  - `opensearchserverless`: `OpenSearchServerlessVpcEndpoint`
  - `sagemaker`: `SageMakerAssociation` and `SageMakerInferenceGateway`

  They are all untested, so deploy refuses to replace them. None of them has a Blood version.

- a3c4dc7: Add ten resources for four optional services. All are **Untested**, and none has a Blood version. They only follow AWS's documentation, and deploy refuses to replace them. Install the package of the service, such as `@notation/blueprints-aws-securityhub`, and import the classes from its path:

  - `@notation/aws/resources/securityhub`: `SecurityHubHub`, `SecurityHubStandard`, `SecurityHubAutomationRule` and `SecurityHubConfigurationPolicyAssociation`
  - `@notation/aws/resources/config-service`: `AWSConfigConfigurationAggregator` and `AWSConfigRemediationConfiguration`
  - `@notation/aws/resources/inspector2`: `Inspector2Filter`
  - `@notation/aws/resources/workspaces`: `WorkSpacesIpGroup`, `WorkSpacesWorkspaceDirectory` and `WorkSpacesWorkspace`

  Destroying a `WorkSpacesWorkspace` deletes the files of its user, and destroying a `SecurityHubHub` turns off Security Hub CSPM for the account in the region.

- 473f52f: Add 11 resources to three AWS services. Import them from `@notation/aws/resources/<service>`:

  - Amazon SES version 1 (`ses`): `SESConfigurationSet`, `SESConfigurationSetEventDestination`, `SESReceiptRuleSet` and `SESActiveReceiptRuleSet`
  - Systems Manager (`ssm`): `SystemsManagerDefaultPatchBaseline`, `SystemsManagerPatchGroupRegistration`, `SystemsManagerDocumentPermission` and `SystemsManagerMaintenanceWindowTask`
  - S3 Control (`s3-control`): `S3ControlAccessPointPolicy`, `S3ControlAccessGrantsInstance` and `S3ControlMultiRegionAccessPoint`

  `SystemsManagerDocumentPermission` shares a document with every AWS account only if you set `Public: true`. The input of a `SystemsManagerMaintenanceWindowTask` comes from a credential or a file, and the state doesn't store it.

  They are all **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- 7e99b69: Add 3 resources for optional AWS services. All of them are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version. Install the blueprint package of a service, such as `@notation/blueprints-aws-shield`, and import its classes from the path of the service, such as `@notation/aws/resources/shield`:

  - `shield`: `ShieldProtectionGroup`
  - `support-app`: `SupportAppSlackChannelConfiguration`
  - `xray`: `XRayGroup`

- 4934496: Add 10 AWS resources. All are **Untested**: they only follow AWS's documentation, and deploy refuses to replace them. None has a Blood version.

  - Systems Manager: `SystemsManagerDocument` and `SystemsManagerAssociation` from `@notation/aws/resources/ssm`
  - KMS: `KMSGrant` from `@notation/aws/resources/kms`
  - Kinesis: `KinesisStreamConsumer` and `KinesisResourcePolicy` from `@notation/aws/resources/kinesis`
  - CloudWatch: `CloudWatchAnomalyDetector` and `CloudWatchMetricStream` from `@notation/aws/resources/cloudwatch`
  - CloudWatch Logs: `CloudWatchLogsQueryDefinition`, `CloudWatchLogsResourcePolicy` and `CloudWatchLogsLogAnomalyDetector` in `cloudwatchLogs` from `@notation/aws/resources`

  State doesn't store what can hold a secret. A `SystemsManagerDocument` takes its text from a file, and state has only the path and a hash. A `SystemsManagerAssociation` has no `Parameters` or `TargetMaps`, and a `KMSGrant` doesn't keep the grant token.

- 55e89bf: Add subscriptions, alarms and Kinesis streams.

  - `sns.Subscription` from `@notation/aws/resources` delivers the messages of a topic to a queue, a function, a delivery stream, a mobile app, a phone number or an email address. It doesn't support `http` and `https`, because their URL often contains a secret.
  - `cloudwatchLogs.CloudWatchLogsSubscriptionFilter` from `@notation/aws/resources` sends the events of a log group to a function or a stream.
  - `CloudWatchMetricAlarm` from `@notation/aws/resources/cloudwatch` watches a metric, an expression or a PromQL query. Install `@notation/blueprints-aws-cloudwatch` to use it.
  - `KinesisStream` from `@notation/aws/resources/kinesis` manages a data stream. Install `@notation/blueprints-aws-kinesis` to use it. It is **Untested**, and deploy never replaces it.

  Deploy refuses to create one of these resources if it already exists. None of them has a Blood version.

- 7fe7adc: Add `ElasticLoadBalancingV2TargetGroup`, a target group of an Application, Network or Gateway Load Balancer, and `RDSDBSubnetGroup`, the subnets that an RDS database can use. Install `@notation/blueprints-aws-elastic-load-balancing-v2` or `@notation/blueprints-aws-rds`, and import the class from `@notation/aws/resources/elastic-load-balancing-v2` or `@notation/aws/resources/rds`. Neither of them has a Blood version.
- 6336017: Add 7 AWS resources:

  - `transfer`: `TransferFamilyServer` and `TransferFamilyAccess`
  - `mq`: `MQBroker`
  - `auto-scaling`: `AutoScalingWarmPool` and `AutoScalingInstanceAttachment`
  - `batch`: `BatchSchedulingPolicy`
  - `eventBridge`: `EventBridgeConnection`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. Host keys, passwords of brokers and the secrets of a connection take only credentials. They have no Blood version.

- 5a895c8: Add 26 resources for optional AWS services. Install the blueprint package of a service, such as `@notation/blueprints-aws-workmail`, and import its classes from the path of the service, such as `@notation/aws/resources/workmail`:

  - `chatbot`: `ChatbotConfigurationAssociation`
  - `comprehend`: `ComprehendEndpoint`
  - `connect`: `ConnectContactFlow`, `ConnectContactFlowModule`, `ConnectIntegrationAssociation`, `ConnectLexBotAssociation`, `ConnectAnalyticsDataAssociation` and `ConnectWorkspaceMedia`
  - `cost-and-usage-report-service`: `CostAndUsageReportDefinition`
  - `database-migration-service`: `DatabaseMigrationServiceConnection`
  - `fms`: `FirewallManagerResourceSetAssociation`
  - `gamelift`: `GameLiftScalingPolicy`
  - `glue`: `GlueDevEndpoint`
  - `imagebuilder`: `ImageBuilderLifecyclePolicy`
  - `iotsitewise`: `IoTSiteWiseAssetAssociation`
  - `kinesis-video`: `KinesisVideoStream`
  - `lightsail`: `LightsailLoadBalancer`, without its instances
  - `notifications`: `NotificationsNotificationHub`
  - `s3vectors`: `S3VectorsVectorBucketPolicy`
  - `storage-gateway`: `StorageGatewayAutomaticTapeCreationPolicy`
  - `support-app`: `SupportAppSlackWorkspaceConfiguration`
  - `transcribe`: `TranscribeMedicalVocabulary`
  - `workmail`: `WorkMailAccessControlRule`, `WorkMailGroupMembership`, `WorkMailMailboxPermission` and `WorkMailResourceDelegate`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.

- bfb6477: Add seven AWS resources. They are untested, so plan and deploy refuse to replace them, and none has a Blood version.

  From `@notation/aws/resources`:

  - `dynamodb.DynamoDBBackup`
  - `scheduler.ScheduleGroup`

  From the path of an optional service, such as `@notation/aws/resources/kms`, which needs its own package:

  - `ACMAcmeEndpoint` from `acm`, with `@notation/blueprints-aws-acm`
  - `CodeDeployOnPremisesInstance` from `codedeploy`, with `@notation/blueprints-aws-codedeploy`
  - `KMSAlias` from `kms`, with `@notation/blueprints-aws-kms`
  - `Route53TrafficPolicyVersion` from `route53`, with `@notation/blueprints-aws-route53`
  - `WAFV2APIKey` from `wafv2`, with `@notation/blueprints-aws-wafv2`

- 6bce3e2: Add five AWS resources. They are **Untested**, so plan and deploy refuse to replace them, and none has a Blood version. Import each from the path of its optional service, such as `@notation/aws/resources/route53`, and install the package of the service:

  - `ElasticLoadBalancingV2Listener` from `elastic-load-balancing-v2`, with `@notation/blueprints-aws-elastic-load-balancing-v2`
  - `SecretsManagerSecret` from `secrets-manager`, with `@notation/blueprints-aws-secrets-manager`. It doesn't set the value of the secret
  - `SystemsManagerMaintenanceWindowTarget` from `ssm`, with `@notation/blueprints-aws-ssm`
  - `AmazonRoute53TrafficPolicyInstance` and `AmazonRoute53VPCAssociationAuthorization` from `route53`, with `@notation/blueprints-aws-route53`

- e371239: Add Untested resources for AWS Backup (`BackupPlan`, `BackupFramework`, `BackupReportPlan`, `BackupRestoreTestingPlan`, `BackupRestoreTestingSelection` and `BackupTieringConfiguration`), Amazon Athena (`AthenaPreparedStatement` and `AthenaSystemTableConfiguration`) and AWS CloudTrail (`CloudTrailChannel`). Each service is optional, so install its Blueprints package. None of these resources has a Blood version.
- Add `CloudFrontPublicKey` to `@notation/aws/resources/cloudfront`. It is a public key that CloudFront uses to check signed URLs and cookies. Use its `Id` in a `CloudFrontKeyGroup`. It has no Blood version.
- 8b90e2e: Add Amazon Connect, its Customer Profiles and AWS IoT SiteWise as optional services.

  - Install `@notation/blueprints-aws-customer-profiles` and import `CustomerProfilesCalculatedAttributeDefinition`, `CustomerProfilesEventStream`, `CustomerProfilesIntegrationWorkflow`, `CustomerProfilesRecommender`, `CustomerProfilesRecommenderFilter`, `CustomerProfilesRecommenderSchema` and `CustomerProfilesSegmentDefinition` from `@notation/aws/resources/customer-profiles`.
  - Install `@notation/blueprints-aws-connect` and import `ConnectContactFlowModuleVersion`, `ConnectContactFlowVersion`, `ConnectNotification`, `ConnectPredefinedAttribute`, `ConnectUseCase` and `ConnectWorkspacePage` from `@notation/aws/resources/connect`.
  - Install `@notation/blueprints-aws-iotsitewise` and import `IoTSiteWiseAccessPolicy` and `IoTSiteWiseAsset` from `@notation/aws/resources/iotsitewise`.

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.

- b1e9e31: Add Amazon ElastiCache and Amazon RDS as optional services. Install `@notation/blueprints-aws-elasticache` or `@notation/blueprints-aws-rds`, and import the classes from `@notation/aws/resources/elasticache` or `@notation/aws/resources/rds`:

  - ElastiCache: `ElastiCacheServerlessCache`, `ElastiCacheServerlessCacheSnapshot`, `ElastiCacheSnapshot`, `ElastiCacheCacheSubnetGroup` and `ElastiCacheCacheSecurityGroup`
  - RDS: `RDSDBProxy`, `RDSDBProxyEndpoint`, `RDSDBClusterEndpoint`, `RDSDBShardGroup`, `RDSGlobalCluster` and `RDSBlueGreenDeployment`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.

- 373d39b: For most AWS resources, an update now keeps the settings that your code leaves out, such as a filter that someone added in the console. Before, many updates removed them, and the plan didn't show it.

  Deploy reads the resource before the update, and sends these settings back. It still removes a setting that you delete from your code. It doesn't send back a setting that can contain a secret, or that AWS doesn't return in full. The description of each resource names these.

  If AWS refuses a setting that deploy sent back, the error names it. Set it in your code then.

- 8daccac: Add databases and their settings to three optional AWS services:

  - `NeptuneDBCluster`, `NeptuneDBInstance`, `NeptuneDBClusterParameterGroup` and `NeptuneDBParameterGroup` in `@notation/aws/resources/neptune`.
  - `RedshiftServerlessNamespace` and `RedshiftServerlessWorkgroup` in `@notation/aws/resources/redshift-serverless`. The administrator's password never gets into the state, and Redshift can keep it in Secrets Manager.
  - `DocDBClusterParameterGroup` in `@notation/aws/resources/docdb`.

  A Neptune cluster and a Redshift Serverless namespace are only deleted with a final snapshot or an explicit `SkipFinalSnapshot`.

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.

- 3c93832: Add Untested resources for more optional AWS services. Install the Blueprints package of each service that you use, such as `@notation/blueprints-aws-databrew`, and import the classes from its path, such as `@notation/aws/resources/databrew`:

  - `opensearchserverless`: `OpenSearchServerlessCollection`, `OpenSearchServerlessCollectionGroup`, `OpenSearchServerlessIndex`, `OpenSearchServerlessIngestionStream` and `OpenSearchServerlessSecurityConfig`
  - `kafka`: `KafkaVpcConnection` and `KafkaAssessment`
  - `kafkaconnect`: `KafkaConnectCustomPlugin` and `KafkaConnectWorkerConfiguration`
  - `lakeformation`: `LakeFormationRegisteredLocation`, `LakeFormationLFTagExpression`, `LakeFormationRLSPolicy` and `LakeFormationIdentityCenterConfiguration`
  - `databrew`: `DataBrewDataset`, `DataBrewProject`, `DataBrewRuleset` and `DataBrewSchedule`
  - `osis`: `OSISPipelineEndpoint`
  - `kinesis-analytics-v2`: `KinesisAnalyticsV2Snapshot` and `KinesisAnalyticsV2ApplicationSnapshot`

  They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.

- d292709: Add databases and their settings to `@notation/aws/resources/rds`:

  - `RDSDBInstance` and `RDSDBCluster` manage MySQL, PostgreSQL and Aurora databases. The master password never gets into the state, and RDS can keep it in Secrets Manager. Deploy refuses to replace a database, and deletes one only with a final snapshot or an explicit `SkipFinalSnapshot`.
  - `RDSDBParameterGroup` and `RDSDBClusterParameterGroup` manage settings of the engine.
  - `RDSOptionGroup` manages optional features, such as the audit log of MySQL.

  `RDSDBInstance` and `RDSDBCluster` are **Untested**. They only follow AWS's documentation. These classes have no Blood version.

- b7b964f: Deploy now asks you to approve the delete or replacement of these resources, because other resources depend on them: `EC2Vpc`, `EC2Subnet`, `EC2SecurityGroup`, `EC2RouteTable`, `EC2InternetGateway`, `EC2NatGateway`, `ECSCluster`, `EFSAccessPoint`, `RDSDBProxy`, `RDSDBClusterEndpoint`, `IAMRole`, `IAMInstanceProfile`, `WAFV2WebACL` and `CognitoResourceServer`.

  A replacement of `ECSCluster`, `EFSAccessPoint` or `IAMRole` also needs `--override-loss-protection`.

  Deploy refuses to replace an `EC2Vpc` or `EC2Subnet` only because an IPv6 input changed, such as `AmazonProvidedIpv6CidrBlock`. To replace it anyway, pass `--replace` with its ID.

- b0d293a: Add AWS Step Functions as an optional service. Install `@notation/blueprints-aws-sfn`, then import `StepFunctionsStateMachine`, `StepFunctionsActivity`, `StepFunctionsStateMachineVersion` and `StepFunctionsStateMachineAlias` from `@notation/aws/resources/sfn`. The version and the alias are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of the four has a Blood version.

### Patch Changes

- Removing a variable from `StageVariables` of an API Gateway `Stage` no longer fails if API Gateway doesn't find the variable yet, just after the stage was created or changed. Deploy now waits and tries again.
- 454e508: Updates of these resources no longer remove what someone else has set and your code leaves out:

  - `EventBridgeRule` keeps its schedule or event pattern, its description and its role.
  - `ECSService` keeps `EnableExecuteCommand`, `EnableECSManagedTags`, `PropagateTags` and `HealthCheckGracePeriodSeconds`. The grace period still goes back to 0 when your code removes the last load balancer.
  - `Route` of an API Gateway HTTP API keeps its `AuthorizationScopes`.
  - `SystemsManagerMaintenanceWindow` keeps its description, time zone, start and end. It keeps its offset if the schedule can have one, such as `TUE#3`.
  - `SystemsManagerPatchBaseline` keeps its description and `AvailableSecurityUpdatesComplianceStatus`.
  - `SystemsManagerParameter` keeps the KMS key of a `SecureString`.
  - `EMRManagedScalingPolicy` keeps its strategy and its index.
  - `CodePipelinePipeline` keeps the encryption key of an artifact store.

  Deploy still removes a setting that you delete from your code, or refuses if AWS can't remove it.

- b3fb65a: Updates of these resources no longer remove what someone else has set and your code leaves out:

  - `LambdaFunctionEventInvokeConfig` keeps its `DestinationConfig`.
  - `AthenaDataCatalog` keeps the `sdk-version` of a Hive metastore.
  - `RedshiftLogging` keeps the `S3KeyPrefix` and the `LogExports` of logs in S3.
  - `SecretsManagerRotation` keeps the `Duration` of the window while the schedule stays the same.
  - `TransferFamilyUser` keeps the `SecondaryGids` in its `PosixProfile`.
  - `AWSConfigRemediationConfiguration` keeps the limits in `ExecutionControls`.
  - `NetworkFirewallRuleGroup` keeps variables, reference sets, custom actions and the `SourceUpdateToken`.
  - `EC2VerifiedAccessInstance` keeps the version of its logs, and the prefix and owner of their bucket.
  - `EC2ClientVpnEndpoint` keeps the log stream, and whether the logs have the context of the authorization policy.
  - `FSxVolume` keeps the SnapLock settings, such as the retention period. It doesn't send back `PrivilegedDelete`.
  - `MQBroker` keeps the `ConsoleAccess` and `Groups` of its initial user when the password changes. This needs the permission `mq:DescribeUser`.
  - `CodeBuildWebhook` and `CodeBuildManualWebhook` keep the `approverRoles` of `PullRequestBuildPolicy`.

  Deploy still removes a setting that you delete from your code, or refuses if AWS can't remove it.

- Updated dependencies [e12fd29]
- Updated dependencies [78ac7d1]
- Updated dependencies [8cacdee]
- Updated dependencies [7e45222]
- Updated dependencies [60a39d2]
  - @notation/core@0.46.0
  - @notation/resource@0.46.0
  - @notation/build@0.46.0
  - @notation/std@0.46.0
  - @notation/utils@0.46.0

## 0.45.0

### Minor Changes

- 32d1543: Add the optional service Amazon ECR, with the package `@notation/blueprints-aws-ecr`. Import `ECRRepository`, `ECRLifecyclePolicy` and `ECRRepositoryPolicy` from `@notation/aws/resources/ecr`. Deploy never deletes the images in a repository itself, and refuses a repository or a policy that already exists. The resources have no Blood version.
- 023b921: Add AWS IoT Core as an optional service. Install `@notation/blueprints-aws-iot` and import its 13 classes from `@notation/aws/resources/iot`:

  - Devices that sign in: `IoTRoleAlias`, `IoTAuthorizer`, `IoTCertificateProvider`, `IoTPolicyVersion` and `IoTProvisioningTemplateVersion`
  - Jobs and files: `IoTJobTemplate` and `IoTStream`
  - Metrics and audits: `IoTFleetMetric`, `IoTCustomMetric`, `IoTDimension`, `IoTScheduledAudit`, `IoTAuditSuppression` and `IoTMitigationAction`

  They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. Deploy never makes a new version of a policy or a provisioning template the default. They have no Blood version.

- 9c46d11: Add Amazon CloudFront as an optional service, with the package `@notation/blueprints-aws-cloudfront`. Import its resources from `@notation/aws/resources/cloudfront`:

  - `CloudFrontCachePolicy`, `CloudFrontOriginRequestPolicy` and `CloudFrontOriginAccessControl`
  - `CloudFrontKeyGroup`, `CloudFrontMonitoringSubscription`, `CloudFrontRealtimeLogConfig` and `CloudFrontContinuousDeploymentPolicy`, which are **Untested**, so deploy refuses to replace them

  Deploy never takes over an existing resource. None of them has a Blood version.

- 4b14242: Add optional AWS services, which you import from `@notation/aws/resources/<service>` after you install the blueprint package of the service. The main services stay in `@notation/aws/resources`. If the package is missing, the import fails with an error that says what to install.

  The first optional service is AWS CodeDeploy, with the package `@notation/blueprints-aws-codedeploy`. Its resource `CodeDeployDeploymentConfig` is **Untested**. It only follows AWS's documentation, and deploy refuses to replace it. It has no Blood version.

- 63600df: Add AWS Systems Manager as an optional service. Install `@notation/blueprints-aws-ssm`, then import `SystemsManagerParameter`, `SystemsManagerMaintenanceWindow` and `SystemsManagerPatchBaseline` from `@notation/aws/resources/ssm`. The maintenance window and the patch baseline are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of the three has a Blood version.

### Patch Changes

- Updated dependencies [72634d9]
- Updated dependencies [4b14242]
  - @notation/resource@0.45.0
  - @notation/core@0.45.0
  - @notation/build@0.45.0
  - @notation/std@0.45.0
  - @notation/utils@0.45.0

## 0.44.0

### Patch Changes

- Updated dependencies [cda7995]
  - @notation/core@0.44.0
  - @notation/build@0.44.0
  - @notation/std@0.44.0
  - @notation/resource@0.44.0
  - @notation/utils@0.44.0

## 0.43.1

### Patch Changes

- Updated dependencies [1cf1b76]
  - @notation/core@0.43.1
  - @notation/build@0.43.1
  - @notation/std@0.43.1
  - @notation/resource@0.43.1
  - @notation/utils@0.43.1

## 0.43.0

### Minor Changes

- 50967ea: Add `dynamodb.Table` to `@notation/aws/resources`, which manages a DynamoDB table with its indexes, stream, encryption, expiry (TTL), point-in-time recovery, deletion protection and tags. Deploy leaves an optional setting alone until config sets it. It refuses to replace a table, because the new table would be empty, unless you override the protection. Deploy doesn't take over a table that it didn't create.
- d15df85: Add `s3.Bucket` and `s3.BucketPolicy` to `@notation/aws/resources`. `Bucket` manages an Amazon S3 bucket with its public access block, object ownership, default encryption, versioning and tags. Deploy leaves a setting alone if config never set it. Notation never deletes objects, and refuses a bucket name that is taken. `BucketPolicy` manages the policy of a bucket, and refuses to replace or delete a policy that it didn't write. The deploying identity needs the `s3` permissions in the AWS S3 docs.
- bc99e59: Add `scheduler.Schedule` to `@notation/aws/resources`, which manages an EventBridge Scheduler schedule. Set its name, its group and the ARN of a role that `scheduler.amazonaws.com` can assume. Deploy updates a schedule in place, and replaces it when its name or group changes. Deploy doesn't take over a schedule that it didn't create.
- bd63be1: Add `sns.Topic` to `@notation/aws/resources`, which manages a standard or FIFO Amazon SNS topic. Deploy generates the topic's name, changes the topic in place and outputs its `TopicArn`. It refuses a topic that already exists, and asks before it deletes a topic with its subscriptions. The deploying identity needs the `sns` permissions in the AWS SNS docs.

### Patch Changes

- 299f72e: Bring the API Gateway resources up to date with their blueprints:

  - Deploy no longer plans the same update each time for an `Api` whose CORS headers or origins have capitals, or whose CORS methods are in lower case, for a `Stage` whose log group ARN ends with `:*`, or for a `Route` whose method is in lower case.
  - Removing `DisableExecuteApiEndpoint`, `AutoDeploy`, `AuthorizationType`, `ApiKeyRequired`, `TimeoutInMillis` and some other fields from config now sets them back to the values of a new resource. API Gateway kept the old values before.
  - Values that API Gateway refuses now fail before deploy calls AWS, such as a route path with a trailing slash, an authorizer without an audience, an empty stage variable or a tag key that starts with `aws:`.
  - `RouteAuth` takes only the `AuthorizerType` `"JWT"`, and requires `JwtConfiguration`. AWS refused every other config.

- 6174e8d: Bring `EventBridgeRule` up to date with its blueprint:

  - Deploy no longer puts the same targets again each time when the config lists them in another order than EventBridge, or leaves out the defaults of an ECS target.
  - Deploy no longer replaces a rule each time when `EventBusName` is the ARN of the bus.
  - Deploy enables a rule that was disabled outside Notation when the config sets no `State`. This includes the rules of `schedule()`.
  - A schedule that EventBridge refuses, such as `rate(5, "minute")` or `rate(1.5, "minutes")`, now fails before deploy calls AWS. So do a schedule on a custom bus, a rule without a pattern or a schedule, and targets that EventBridge refuses.

- 59e7564: Bring `LambdaIamRole`, `LambdaRolePolicy` and `LambdaRolePolicyAttachment` up to date with their blueprints:

  - Removing `Path: "/"` from the config of a `LambdaIamRole` no longer replaces the role.
  - A path, description, session duration or permissions boundary that IAM refuses now fails before deploy sends it to IAM. So does a policy name or a policy document that IAM refuses, such as one with a `Principal`, a `Sid` with a hyphen, or more than 10,240 characters.

- 3d6ede8: Bring the Lambda resources up to date with their blueprints:

  - Removing a setting of a function from config, such as `timeout`, `memory`, `Layers` or `LoggingConfig`, now returns the function to Lambda's default. Before, Lambda kept the old value.
  - Deploy no longer plans the same update each time when `TracingConfig`, `SnapStart` or `LoggingConfig` leaves out a member that Lambda fills with its default.
  - Values that Lambda refuses now fail before deploy calls AWS, such as a `timeout` over 1,800 seconds, more than 5 layers, a one-letter environment variable, or a permission for an action of another service.
  - `LambdaEventSourceMapping` refuses an SQS batch size over 10 without a batching window on an update too. Lambda accepted some of these updates, and left a mapping that it refuses to create again.

- 44dbbf3: Bring `LambdaLogGroup` up to date with its blueprint:

  - Deploy no longer plans the same retention update each time when an account-level retention policy overrides the log group's retention.
  - A log group with `tags: {}` can be created. AWS refused the empty map.
  - A `kmsKeyId` that isn't an ARN, and tags that CloudWatch Logs refuses, now fail before deploy calls AWS.

- 6d5a0a9: Fix deploys that dropped a config key called `__proto__` without an error, such as a tag with that name. The provider now receives the key, and plan shows a change to it.

  A contribution to a map can now also set a key such as `constructor`, which failed before with a conflict. A tag or a map entry with such a name is now removed from a Lambda function, a log group or an API Gateway resource when config no longer sets it.

- Updated dependencies [6d5a0a9]
- Updated dependencies [73444a8]
  - @notation/utils@0.43.0
  - @notation/resource@0.43.0
  - @notation/core@0.43.0
  - @notation/std@0.43.0
  - @notation/build@0.43.0

## 0.42.0

### Patch Changes

- Updated dependencies [ce7c99e]
  - @notation/core@0.42.0
  - @notation/build@0.42.0
  - @notation/std@0.42.0
  - @notation/resource@0.42.0
  - @notation/utils@0.42.0

## 0.41.0

### Minor Changes

- a4fa6f9: **A deploy that deletes data now needs your approval.** This can stop a CI job that worked before. `deploy` lists what would be lost, such as the messages in a queue, and asks. If it can't ask, it changes nothing, exits with code 3 and prints a command with `--approve <code>`. The code approves only that list, for that app and stage. `notation destroy` works in the same way, and asks before it deletes anything.

  Pass `--yes` to go on without a question, for example in a job that removes preview stages. `watch` never deletes data.

  `deployApp` and `destroyApp` have an `approval` option. Without it, they refuse to delete data. Pass the `approval` from `reviewApp`, or `"all"`.

  Each resource class has to set `deletes` to the name of the data that a delete loses, such as `"messages"`, or to `false`:

  ```ts
  const queue = resource<QueueSchema>({
    type: "aws/sqs/Queue",
    provider: "@notation/aws/resources",
    deletes: "messages",
  });
  ```

- 72038fd: Notation saves the AWS account and region of a stage. `plan`, `deploy` and `destroy` stop before they read or change a resource if `AWS_REGION` or the AWS credentials point to another place. Before, a deploy in another region created a second copy of the resources, and a destroy forgot the original ones.

  A stage from an earlier release gets its account and region from the ARNs in its state. If a record has no ARN and the other records don't help, pass `--confirm-target <account>/<region>` after you have checked where the resource is. If an earlier release already deployed a stage in several regions, run `destroy` in each listed account and region, starting with any retired instances.

  An earlier CLI ignores the saved account and region, so update it on every machine and update `@notation/aws` in each TypeScript project. The Blood CLI needs a new state store for a stage with AWS resources: update `@notation/cloudflare`, let the active deploys of every stage finish, and run `notation state deploy`.

  With the Blood CLI, the TypeScript classes that call the clients of `@notation/aws` stay in the AWS account that the login check found. A profile that switches accounts during `plan`, `deploy` or `destroy` now stops the command. Before, a class of the app could create, change or delete a resource in the other account.

- a4fa6f9: `plan`, `deploy` and `destroy` check the login of each provider that the app uses, before they create or change anything. They print the account and the region, or the command that fixes the login. Deploy loads the app before it creates a state store, so a missing login no longer leaves a new store behind.
- a4fa6f9: Plans, events and error messages don't contain the values of sensitive params any more. JSON has `{ "$hidden": true }` in their place. A field can also hide only a part of its value with `sensitive: { path: ["Variables", "*"] }`.

  `PlanNode.params` is absent if Notation can't load the class of a resource, because it can't tell which values are secret.

- a4fa6f9: For a short time after an update, `plan` and `deploy` ignore a field that the provider still returns with its old value. They used to report it as drift. SQS, for example, can return the old value for up to a minute.
- a4fa6f9: Every resource ID now starts with its provider and product. `sqs-queue:orders` is `aws:sqs-queue:orders`, and a KV namespace with the ID `orders` is `cloudflare:kv-namespace:orders`. Resources of different providers or types can now have the same name in your code.

  The first deploy or destroy renames the IDs in the state. It doesn't change or replace any resource. After that, an earlier version of the CLI refuses to work with the app. Its error message says to destroy the stack. Don't do that. Upgrade the CLI instead.

  Use the new IDs in `--replace`, `--credential` and `--override-loss-protection`, and in scripts that read JSON output.

  If you share state, update the CLI on every machine and CI job before the first deploy with this version.

  If you run your own dispatcher with the embedded runtime, a worker on this version can continue an execution that version 0.40 started. See the note about that.

- a4fa6f9: `plan`, `deploy`, `destroy` and `watch` have new output. A plan shows each changed field with its old and new value, says what happens to the old copy of a replaced resource, and lists changes that lose data last. A deploy shows one row for each change, says what it waits for, and ends with the result and the public URLs. An error appears once, with the call that failed and the place in your code.

  `notation status` lists what is deployed, from the saved state.

  `notation plan` works before the state store exists.

  `deployApp` and `destroyApp` return the result of the run. The JSON events have a time, and `reconciler.resource.finished` and `reconciler.run.finished` say what happened to each resource and to the whole run. Plan nodes have `changes` and `group`, and a resource class can set `publicUrls`.

### Patch Changes

- 72038fd: If SQS cannot confirm a queue, check the queue name, AWS region and `sqs:GetQueueUrl` permission. A successful lookup without a queue URL now stops the operation.

  Notation retries API Gateway conflicts caused by concurrent edits. After an interrupted route or authorizer create, a missing API means the child is gone. A missing continuation page stops the lookup.

- 72038fd: Use matching releases of the native CLI and the TypeScript packages. The Blood engine now stops if your app overrides a built-in operation or rule such as `rejectChange`. Use `--engine typescript` to keep the override. If you remove a declaration that used a different provider package for a built-in type, use the TypeScript engine with that package installed for cleanup.

  For TypeScript apps, Blood can use the app's AWS SDK credentials, including container roles, without the AWS CLI. Independent provider operations can run concurrently. Keep request-specific values out of shared variables. The CLI can resolve a workspace root installation. It passes the state token to Blood over a pipe. It refuses to print the token to a terminal.

  For Blood projects, both engines use Blood to build single-file and Lambda ZIPs. You can remove the system `zip` dependency. Keep existing archives to avoid a new upload just because the rebuilt ZIP has a different hash.

- 72038fd: Stateful deployments check the lock before provider changes, including AWS retries through the Smithy Node transport, Docker builds, logins and pushes, and guarded 1Password creates. If another deployment takes the lock, requests already sent can still succeed. Check the affected resources before retrying. Stateless deploys take no lock.

  For custom providers, the reconciler checks global `fetch` requests except GET and HEAD and rejects automatic redirects on writes. With other clients, call `beforeChange` from `@notation/resource` and await it before each write attempt. For internal retries, pass the signal from `changeSignal` after the check.

  Hosts can install callbacks with `setBeforeChange` or scope checks to an operation with `guardChanges` from `@notation/reconciler`. Custom `DeploymentHoldLease` implementations must provide `renew` and `changeSignal`. Stopping a lease invalidates it locally.

- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [72038fd]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [a4fa6f9]
- Updated dependencies [77681bf]
- Updated dependencies [72038fd]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [805b6ea]
- Updated dependencies [a4fa6f9]
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [72038fd]
  - @notation/core@0.41.0
  - @notation/resource@0.41.0
  - @notation/std@0.41.0
  - @notation/build@0.41.0
  - @notation/utils@0.41.0

## 0.40.0

### Minor Changes

- 74d0ea4: Declare apps in Blood and run either Blood or TypeScript declarations with either deployment engine. Keep existing resource IDs, SQLite records and shared state when switching. Blood users install the native CLI and simulator with `blood/install.sh`, and apps fetch the package `notation` from Git.

  Lambda updates preserve unchanged credentials and keep secret values out of state. EventBridge `once` schedules require a whole UTC minute between 1970 and 2199.

### Patch Changes

- e037054: Upgrade to `@notation/blueprints-cloudflare` 0.14 and `@notation/blueprints-core` 0.2.2. The client recognises more errors of DNS records and Workers routes.
- 01bc47f: Upgrade to `@notation/blueprints-cloudflare` 0.15, which adds D1 and Queues, and `@notation/blueprints-aws-eventbridge` 0.5.
- Updated dependencies [74d0ea4]
- Updated dependencies [e037054]
  - @notation/core@0.40.0
  - @notation/resource@0.40.0
  - @notation/build@0.40.0
  - @notation/std@0.40.0
  - @notation/utils@0.40.0

## 0.39.1

### Patch Changes

- Updated dependencies [7a55602]
  - @notation/core@0.39.1
  - @notation/build@0.39.1
  - @notation/std@0.39.1
  - @notation/resource@0.39.1
  - @notation/utils@0.39.1

## 0.39.0

### Patch Changes

- @notation/build@0.39.0
- @notation/core@0.39.0
- @notation/resource@0.39.0
- @notation/std@0.39.0
- @notation/utils@0.39.0

## 0.38.0

### Patch Changes

- Updated dependencies [34fbf20]
  - @notation/core@0.38.0
  - @notation/build@0.38.0
  - @notation/std@0.38.0
  - @notation/resource@0.38.0
  - @notation/utils@0.38.0

## 0.37.0

### Patch Changes

- Updated dependencies [ba443db]
  - @notation/core@0.37.0
  - @notation/resource@0.37.0
  - @notation/build@0.37.0
  - @notation/std@0.37.0
  - @notation/utils@0.37.0

## 0.36.0

### Patch Changes

- Updated dependencies [97b31eb]
- Updated dependencies [97b31eb]
- Updated dependencies [97b31eb]
  - @notation/core@0.36.0
  - @notation/resource@0.36.0
  - @notation/std@0.36.0
  - @notation/build@0.36.0
  - @notation/utils@0.36.0

## 0.35.0

### Minor Changes

- db559b5: Plan and deploy compare Dates by their instant. Before, two Dates with the same instant on an immutable param, or on an immutable output after an update, counted as changed, and a change from a Date to an object was missed. Maps, Sets and Errors are now compared by their members and messages: before, any two Maps, any two Sets or any two Errors counted as equal. The diff that plan shows has a Date as its ISO timestamp, a Map as its `[key, value]` pairs, a Set as a list and an Error as its message, not as `{}`.

  `Api.CreatedDate` and `LambdaIamRole.CreateDate` are now immutable, following the blueprints that prove that no update changes them. `~state` can read them.

### Patch Changes

- Updated dependencies [db559b5]
  - @notation/resource@0.35.0
  - @notation/core@0.35.0
  - @notation/std@0.35.0
  - @notation/build@0.35.0
  - @notation/utils@0.35.0

## 0.34.0

### Minor Changes

- 9f168f2: These outputs are now immutable, following the blueprints that prove that no update changes them: `Api.ApiEndpoint`, `SecretsStoreSecret.SecretId`, and `R2PublicAccess.Domain` and `Url`. `~state` can read them, and plan no longer shows a possible replace of a resource that reads one of them while the resource that has it is updated.

### Patch Changes

- @notation/core@0.34.0
- @notation/std@0.34.0
- @notation/build@0.34.0
- @notation/resource@0.34.0
- @notation/utils@0.34.0

## 0.33.0

### Minor Changes

- 40af5eb: A computed output in a resource schema can now be marked `immutable: true`, which declares that only a replace changes it. `resource["~state"].outputRef(key)` can read such an output, and also a computed `primaryKey`, which counts as immutable without the flag. Before, `~state` could read only params.

  The types cannot check this claim, so deploy checks it after each update. When an update changes an immutable computed output or a computed `primaryKey`, deploy records the new value and then fails with an error that names the output.

  These AWS outputs are now immutable: `LambdaFunction.FunctionArn`, `Queue.QueueArn`, `LambdaIamRole.Arn` and `RoleId`, `EventBus.Arn`, `DefaultEventBus.Arn`, `EventBridgeRule.Arn`, `LambdaEventSourceMapping.EventSourceMappingArn` and `Api.ExecuteApiSourceArn`.

### Patch Changes

- 40af5eb: Fix updates of a standard `Queue` that SQS refused because they set FIFO attributes to their defaults.
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
  - @notation/resource@0.33.0
  - @notation/core@0.33.0
  - @notation/std@0.33.0
  - @notation/build@0.33.0
  - @notation/utils@0.33.0

## 0.32.1

### Patch Changes

- @notation/build@0.32.1
- @notation/core@0.32.1
- @notation/resource@0.32.1
- @notation/std@0.32.1
- @notation/utils@0.32.1

## 0.32.0

### Minor Changes

- 99c1dac: The Lambda, API Gateway, SQS and IAM resources call AWS through the clients of the `@notation/blueprints-aws-*` packages, and act on each error as the blueprints describe it.

  - `LambdaFunction` changes `Tags` in place, where it used to replace the function. It sends an `Architectures` change with the code update, which applies it, and changes `CodeSigningConfigArn` in place. Removing `VpcConfig` from config now removes the function from its VPC, and a function without a VPC no longer reads as drift. A VPC function whose config leaves out `Ipv6AllowedForDualStack` no longer reads as drift, which Lambda's `false` for it made it do. A function that is `Inactive` after being idle now reads as settled, so a deploy over it no longer waits until it gives up. A function whose state is `Failed` fails the read at once, where deploy used to wait for it. The `CodeSigningPolicy` and `SigningConfigArn` params and the `ImageUri` output are removed, as Lambda has no such settings.
  - API Gateway `Api`, `Stage` and `LambdaIntegration` remove a setting that config no longer sets. `Api` no longer takes `RouteKey`, which API Gateway refuses without a target. `LambdaIntegration` changes `IntegrationType` and `IntegrationSubtype` in place. A stage's `AccessLogSettings` needs both of its members.
  - `LambdaIamRole` changes its trust policy and permissions boundary in place, where it used to replace the role.
  - `Queue` refuses a name whose `.fifo` ending doesn't match `FifoQueue`, and `ContentBasedDeduplication` on a standard queue. A queue that the credentials can't access fails the deploy, where it used to be treated as missing.

- 99c1dac: `EventBus`, `DefaultEventBus` and `EventBridgeRule` call EventBridge through the `EventBridge` client of `@notation/blueprints-aws-eventbridge`, and act on each error of their calls as the event bus, rule and target blueprints describe it. A call that EventBridge throttles, or answers with `ConcurrentModificationException` or `InternalException`, is tried again by deploy, after the SDK's own retries. An error of an EventBridge call has AWS's message, and deploy prints the service, the command, the status and AWS's error code below it.

  `PutTargets` and `RemoveTargets` can answer 200 and still list a target in `FailedEntries`. When every failed entry is a `ConcurrentModificationException`, deploy now tries the operation again, in place of failing. `EventBridgeRule` reads every page of a rule's targets, in place of the first page only.

  The params and read result of `EventBridgeRule` are typed by the blueprint client in place of `@aws-sdk/client-eventbridge`. A target's `DeadLetterConfig` needs an `Arn`, which EventBridge requires.

### Patch Changes

- 99c1dac: Changing the `Tags` of an API Gateway API or stage now updates them in place, where it used to replace the API or stage.

  A stage now removes a `ClientCertificateId` that config no longer sets, and sets `DataTraceEnabled`, `DetailedMetricsEnabled` and `LoggingLevel` back to `false`, `false` and `"OFF"` when config no longer sets them. API Gateway can't remove a stage's description or throttling limits, so deploy now fails with a message saying what to set instead, where it used to leave the old value in place without saying so.

  Removing a status code or a mapping from a Lambda integration's `ResponseParameters` now removes it. Before, the removal did nothing.

- 99c1dac: An API Gateway stage whose `DefaultRouteSettings` sets only some settings no longer plans an update on every deploy. Drift detection now leaves out the settings that API Gateway fills in and config doesn't set: `DetailedMetricsEnabled` of `false`, on a WebSocket API also `DataTraceEnabled` of `false` and `LoggingLevel` of `"OFF"`, and the account's throttling limit that a stage given only the other limit gets. A setting changed to another value outside notation is still set back.

  An entry of a stage's `RouteSettings` that sets only one throttling limit no longer plans an update on every deploy either. Drift detection leaves out the account's value of the other limit that API Gateway fills in, so a change made outside notation to that limit isn't detected.

- 99c1dac: `LambdaRolePolicyAttachment` reads its attachment through `ListAttachedRolePolicies`, so deploy attaches a managed policy again when it was detached outside notation. Deploy now needs `iam:ListAttachedRolePolicies` on the role.
- 99c1dac: `LambdaIamRole` removes a permissions boundary that was added to the role outside notation, when config sets none. It also clears the role's description when config no longer sets one, or when one was added outside notation. IAM can't remove a description, so deploy sets it to `""`.

  `LambdaIamRole` also sets `MaxSessionDuration` back to 3600, IAM's default, when config no longer sets it.

- Updated dependencies [99c1dac]
- Updated dependencies [99c1dac]
  - @notation/utils@0.32.0
  - @notation/build@0.32.0
  - @notation/core@0.32.0
  - @notation/std@0.32.0
  - @notation/resource@0.32.0

## 0.31.0

### Patch Changes

- Updated dependencies [2fac64b]
  - @notation/core@0.31.0
  - @notation/build@0.31.0
  - @notation/std@0.31.0
  - @notation/resource@0.31.0
  - @notation/utils@0.31.0

## 0.30.0

### Minor Changes

- 91cae50: `LambdaLogGroup` calls CloudWatch Logs through the `CloudWatchLogs` client of `@notation/blueprints-aws-cloudwatch-logs`, and acts on each error of its calls as the log group blueprint describes it. A call that CloudWatch Logs throttles, or answers with `OperationAbortedException` or `ServiceUnavailableException`, is tried again by deploy, after the SDK's own retries. `@notation/aws` no longer depends on `@aws-sdk/client-cloudwatch-logs`.

  An error of a CloudWatch Logs call has AWS's message. Deploy prints the service, the command, the status and AWS's error code below it, such as `AWS cloudwatch-logs DeleteLogGroupCommand (status 400, code InvalidParameterException)`.

  `LambdaLogGroup` accepts as `retentionInDays` only the values that CloudWatch Logs accepts, such as 1, 7, 30 or 365, and refuses any other number when it is declared. Its type is now the union of those values in place of `number`, so code that passes a value typed as `number` no longer compiles, which makes this a minor release. `retentionInDays` is optional, and also accepts `null`: without a value, the log group's events never expire. A log group whose events never expire is read with a `retentionInDays` of `null`, in place of 0. Deploy compares it with the config, so it puts back a retention that was removed outside Notation, and deletes the retention policy of a log group whose config sets none.

  When a log group in AWS has a retention that the blueprint doesn't list, such as a value that AWS added after the blueprint, deploy warns that the read of the log group returned an invalid `retentionInDays`, and sets the retention to the configured value.

### Patch Changes

- 047890f: The role of a `lambda()` or `$lambda` no longer grants `logs:CreateLogGroup`. When the role granted it, through the managed policy `AWSLambdaBasicExecutionRole`, the function's log group was sometimes created again a few seconds after destroy deleted it. The managed policy is no longer attached. The role's inline policy, `<id>-role-policy`, grants `logs:CreateLogStream` and `logs:PutLogEvents` on the function's log group. `LambdaGroup` has a `logGroup` property, and its `policy` is always deployed.

  Deploy creates a function's log group and the inline policy before the function, and destroy deletes the function before them, so the function can't run before the role is allowed to write to the log group. Deploy generates the name of a new log group, such as `/aws/lambda/<app>--<stage>--<id>-log-group-1a2b3c4d`, and sets the function's `LoggingConfig.LogGroup` to it. A log group that a deployment already has keeps its name and its logs.

  A `physicalName` rule takes a `prefix`, which starts each name that deploy generates.

- 047890f: A deploy that updates a Lambda function waits until Lambda has finished the update. While an update is in progress, invocations run the previous code and configuration.
- Updated dependencies [047890f]
- Updated dependencies [54814df]
- Updated dependencies [91cae50]
- Updated dependencies [91cae50]
  - @notation/resource@0.30.0
  - @notation/core@0.30.0
  - @notation/build@0.30.0
  - @notation/std@0.30.0
  - @notation/utils@0.30.0

## 0.29.0

### Patch Changes

- Updated dependencies [d657c95]
  - @notation/resource@0.29.0
  - @notation/build@0.29.0
  - @notation/core@0.29.0
  - @notation/std@0.29.0
  - @notation/utils@0.29.0

## 0.28.1

### Patch Changes

- Updated dependencies [b20b20f]
  - @notation/core@0.28.1
  - @notation/build@0.28.1
  - @notation/std@0.28.1
  - @notation/resource@0.28.1
  - @notation/utils@0.28.1

## 0.28.0

### Patch Changes

- Updated dependencies [b9606bb]
  - @notation/core@0.28.0
  - @notation/std@0.28.0
  - @notation/build@0.28.0
  - @notation/resource@0.28.0
  - @notation/utils@0.28.0

## 0.27.1

### Patch Changes

- @notation/core@0.27.1
- @notation/std@0.27.1
- @notation/build@0.27.1
- @notation/resource@0.27.1
- @notation/utils@0.27.1

## 0.27.0

### Patch Changes

- @notation/build@0.27.0
- @notation/core@0.27.0
- @notation/resource@0.27.0
- @notation/std@0.27.0
- @notation/utils@0.27.0

## 0.26.0

### Minor Changes

- 5436b53: Output refs are typed as refs (RFC 0027). `resource.outputRef(key)` returns an `OutputRef<T>`, `resource.credentials.<name>` a `CredentialRef<T>`, and `resource["~state"].outputRef(key)` a `StateRef<T>`. A ref used as a string, such as `new URL(queue.url)`, now fails the type check. `outputRef` no longer removes `undefined` from an optional output.

  - `@notation/resource` exports the types `Input<T>`, `DeepInput<T>`, `Resolved<T>`, `ResolvedValues<T>` and `Derived<T>`, and `text`, `all` and `map` to compute with refs: `` text`${queue.arn}-*` ``, `api.url.map((url) => new URL(url).host)`. `isDerived` checks whether a value is a derived value. Plan shows a derived value once its refs are known, and only its own path is unknown before then. A resource's `config` and `contribute` take `DeepInput` of the params. `text` and `all` are marked `@resource`, so a function bundle that calls them fails to build.
  - Each ref has a `kind`: `"output"`, `"credential"` or `"state"`. `StateOutputRef` is removed: a `~state` ref has the kind `"state"`. `isCredentialRef` and `isStateRef` check the kind. `outputRef(key)` throws for a credential key: use `credentials.<key>`.
  - `deriveParams` receives config, and the config of its dependencies, with their refs filled in. At plan, reading an unknown ref in config throws `PendingOutput`. So does reading a credential that plan expects deploy to rotate. Reading a value in config that is a ref to the resource's own physical name, or a credential, throws, at plan and at deploy. A `deriveParams` that annotates `deps` types it as `ResolvedDependencies<Deps>`. A helper that `deriveParams` calls with `deps.x`, and that types its argument as a resource instance type such as `WorkerScriptInstance`, must type it as `ResolvedDependency<WorkerScriptInstance>` instead, because the type of `deps.x` leaves out the instance's private members. `@notation/resource` exports `ResolvedDependency`. Each entry of `deps` is now a view of the dependency, an object whose prototype is the dependency, at plan and at deploy, so `deps.x === x` is false. Before, deploy passed the instance. The `config` of each view is a copy, so a change to `deps.x.config` doesn't change `x.config`.
  - `contribute` takes a `~state` ref only where the value can be `undefined`, because the ref resolves to `undefined` when state has no record. A contribution can leave out a field of an object, but not an item of an array: `DeepPartial` keeps the items of an array required, and so does the type of the items that `collect` receives. A `collect` rule can declare items narrower than that, and `contribute` takes the declared type. A read result (`Result<S>`) is typed with `DeepPartial` too, so the items of an array in a read result are now required too. A Worker script's `Bindings` and `DurableObjectTransferSources` take whole items, where they took any value, and a Lambda role policy's `PolicyDocument` takes whole statements.
  - `contribute(fn, { deps })` is deprecated, on a resource and on `kvJson()`. Contribute values with `text`, `map` or `all` instead. At deploy, the function receives the config of its deps with their refs filled in, as at plan. Its `deps` is typed as `ResolvedDependencies<Deps>`.
  - A `map` function that returns a promise, a function, or an object that is not a plain object or an array, such as a `URL` or a `Date`, fails, at any depth.
  - `OutputRefStringError` names `text` and `map` as the fix.
  - `@notation/aws`: `queue.arn`, `queue.url`, `bus.arn` and `bus.name` are `OutputRef<string>`. A dead-letter queue's `queue` and a `PolicyStatement`'s `Resource` take `Input<string>`. A `$lambda`'s `env` is `EnvVars`, a `Record<string, Input<string> | CredentialRef<string>>`. `lambda.env()` and `LambdaEnv` give plain values, and a credential as a `string`. `lambda.env()` throws outside the function, where it returned the declared values, which can be refs. A test that imports a function's module and calls `env()` must resolve imports with the `notation-runtime` export condition. The role policy's params hold `ResolvedPolicyStatement`. `@notation/aws/lambda` exports the types `OutputRef`, `CredentialRef`, `Derived`, `Resolved` and `ResolvedValues`, which the type of a declaration names.
  - `@notation/cloudflare`: a Worker's binding takes `Input<string> | CredentialRef<string>`. An output ref or a derived value that isn't a credential binds as plain text, where it failed before. A Worker that binds a `~state` ref fails. A Worker can bind an R2 bucket whose `Jurisdiction` is a ref or a derived value, and plan shows that binding as unknown until the jurisdiction is known. `environmentVariables` of a container take `Record<string, Input<string>>`, and `kvJson()`'s `value` and `contribute` take `DeepInput`. When the `Condition`, `ExpiresOn` or `NotBefore` of an `AccountToken` holds an unknown ref, plan marks every param that config doesn't set as unknown. Before, only the path of the ref was unknown. `@notation/cloudflare/workers` exports the same types as `@notation/aws/lambda`, for the type of a Worker declaration.
  - `@notation/build`: `Bundle` types its config as plain values. The analysis of a module counts a tagged template, such as `` text`…` ``, as a call of its tag.

### Patch Changes

- Updated dependencies [fec8033]
- Updated dependencies [5436b53]
- Updated dependencies [c8f08a2]
  - @notation/core@0.26.0
  - @notation/resource@0.26.0
  - @notation/build@0.26.0
  - @notation/std@0.26.0
  - @notation/utils@0.26.0

## 0.25.0

### Minor Changes

- a54a8a4: `@notation/build/resources` exports `bundle()` and the `Bundle` resource. A bundle takes an entry and generated modules, and deploy builds it with Rolldown, with the build options of a `$lambda` or `$worker` bundle. Its params hold the hash of the file that it writes, and its outputs have the shape of a `std.fs.File`. `BundleLike` and `isBundle()` describe and recognise a bundle, including one from another installed copy of the package. Each build writes `dist/.bundles/<id>/inputs.json`, so a plan skips the build when no input has changed.

  - `lambda()` accepts a bundle built for `node` as its `code`, and calls `index.<handler>`. `@notation/aws` and `@notation/cloudflare` now depend on `@notation/build`.
  - `@notation/cloudflare/workers` exports `worker()`, which declares a Worker whose code is a bundle built for `workerd`. It binds the same values as `$worker`, and hosts a Durable Object namespace whose class the bundle's entry exports.
  - `notation watch` redeploys when a file that a bundle read changes, outside `node_modules`.
  - `@notation/build` exports `functionBuildOptions()`, the full Rolldown options of a function's bundle. The runtime builds of `notation compile` now run with the real path of the project root as their `cwd`. In a project whose root path is a symlink, the code of each existing `$worker` and `$lambda` changes once, because Rolldown writes paths in the output relative to `cwd`. The next deploy redeploys each of these functions once.

### Patch Changes

- Updated dependencies [a54a8a4]
- Updated dependencies [cf72708]
  - @notation/build@0.25.0
  - @notation/resource@0.25.0
  - @notation/core@0.25.0
  - @notation/std@0.25.0
  - @notation/utils@0.25.0

## 0.24.1

### Patch Changes

- 99eb8e8: The `id` option of `kvJson()`, `queue()`, `jwtAuthorizer()`, `api()`, `eventBus()`, `rule()`, `schedule()`, `lambda()` and `$lambda` takes an id built from another id. `NameSafe` and `IdOption` still check a string literal such as `"flags"` in full. A template literal type such as `${string}-config` now passes when its fixed parts hold only letters, digits, hyphens and underscores, so `${string}.config` is still a type error. Plain `string` now passes. The holes of a template and a plain string are checked when the resource is declared, as before.
- Updated dependencies [99eb8e8]
- Updated dependencies [02ee5cd]
  - @notation/utils@0.24.1
  - @notation/resource@0.24.1
  - @notation/core@0.24.1
  - @notation/std@0.24.1

## 0.24.0

### Patch Changes

- 386a2a9: `kvJson()` in the new `@notation/cloudflare/kv` entry point declares a JSON document in a KV key, with a `schema` option. It returns a `KVJsonGroup` with `schema`, `value` and `contribute`. Any infra module can add object keys to the document with `contribute`, and the parts merge as a Lambda's `Environment` does. Plan and deploy check the merged document against the schema before they write it. Each contribution is typed as a `JsonPartial` of the schema's input.

  `cloudflare.kv.KVJsonValue` in `@notation/cloudflare/resources` is the resource that `kvJson()` declares. Its `Value` param is a JSON value, written with sorted keys. Its validator refuses a value that `JSON.stringify` would change, such as `NaN`, a `Date`, a sparse array or a nested `undefined`, an object key named `__proto__`, and a text of more than 25 MiB. A read of text that is not JSON, or JSON that the validator refuses, returns the text as a string, so plan shows an update rather than failing. Text too long to hold as a JSON string within 25 MiB reads as a short string that gives its length.

  `readKVJson(namespace, key, schema)` and `KVJsonError` in `@notation/cloudflare/workers` read a JSON document in a Worker. `readKVJson()` returns `undefined` for a missing key, and throws `KVJsonError` for text that is not JSON or a value that fails the schema.

  The `JsonValue` type of the KV API calls is replaced by `Json`, which `json()` bindings use. A pending write check of a `KVValue` now names the class in its message.

  `assertId`, `isNameSafe`, `ID_MAX_LENGTH`, `NameSafe` and `IdOption` move from `@notation/aws` to `@notation/utils`, and `@notation/aws` re-exports them. The error for a missing id no longer says that the id is the base of the AWS name.

- Updated dependencies [cfd0daf]
- Updated dependencies [386a2a9]
- Updated dependencies [8e240be]
- Updated dependencies [cfd0daf]
- Updated dependencies [386a2a9]
- Updated dependencies [cfd0daf]
  - @notation/core@0.24.0
  - @notation/resource@0.24.0
  - @notation/utils@0.24.0
  - @notation/std@0.24.0

## 0.23.0

### Patch Changes

- Updated dependencies [d1b66f5]
- Updated dependencies [eddbf36]
  - @notation/core@0.23.0
  - @notation/resource@0.23.0
  - @notation/std@0.23.0
  - @notation/utils@0.23.0

## 0.22.0

### Patch Changes

- Updated dependencies [524adee]
- Updated dependencies [27ddfb5]
  - @notation/core@0.22.0
  - @notation/resource@0.22.0
  - @notation/std@0.22.0
  - @notation/utils@0.22.0

## 0.21.0

### Patch Changes

- Updated dependencies [c290823]
- Updated dependencies [ce4a9e1]
  - @notation/resource@0.21.0
  - @notation/core@0.21.0
  - @notation/std@0.21.0
  - @notation/utils@0.21.0

## 0.20.0

### Patch Changes

- Updated dependencies [aa8eea2]
- Updated dependencies [a9e3fe4]
  - @notation/resource@0.20.0
  - @notation/core@0.20.0
  - @notation/std@0.20.0
  - @notation/utils@0.20.0

## 0.19.0

### Minor Changes

- 3628aa5: The AWS provider deploys to the region in `AWS_REGION`, instead of always to `us-west-2`. `AWS_REGION` is required: deploy fails with an error that asks for it when it is not set. To keep deploying a project that was deployed before, set `AWS_REGION=us-west-2`.
- 19036ae: Deploy needs one new IAM permission, `logs:DescribeLogGroups`, for the log group's read. An authorizer is now looked up with `GetAuthorizers`, which needs `apigateway:GET` on the API's authorizers. A deploy that changes a log group's `kmsKeyId` or `tags` also needs `logs:AssociateKmsKey` or `logs:DisassociateKmsKey`, and `logs:ListTagsForResource`, `logs:TagResource` and `logs:UntagResource`.

  A deploy now takes over a resource that already exists, instead of failing. This recovers a resource that an earlier deploy created but did not record.

  - When a resource's `create` reports that the resource already exists, deploy takes the resource over, for every resource class. It reads the resource, records it with the params that the read returned, and then updates, replaces or keeps it. Every AWS name that Notation makes starts with `<app>--<stage>--`, so a resource with the same key belongs to the same deployment. Deploy does not check who made the resource. Deploy output prints `Took over <id>: it already existed, so deploy read it and now compares it with config` for each takeover.
  - `@notation/resource` adds `ResourceAlreadyExistsError`. A `create` handler throws it when the provider refuses the create because the resource already exists. A provider package should start each resource's name with the app and the stage, with `physicalName` on the name's schema item or with `scopedPhysicalName`, because deploy takes over any resource with the same key.
  - Deploy writes a state record with `lastOperation: "creating"` before it calls a resource's `create`, and replaces it when the create is done. Plan and deploy decide **create** for a resource with a `creating` record, and its dependents plan against unknown outputs. `notation plan` prints `recovers a create that an earlier deploy did not finish` under such a create.
  - `find` now takes only `params`, and `create` no longer receives a token. `find` returns the key of the one resource that a create with those params makes, throws `ResourceNotFoundError` when there is none, and must fail when several match. Deploy calls `find` before every `create` of a class that has `find`, and takes over what it finds. A resource whose key the provider assigns, such as an API Gateway API, is then not made a second time.
  - When the lookup of a create with an unknown outcome finds the resource, deploy takes it over too, and puts what is missing, such as a log group's retention, in the same deploy.
  - After a takeover, deploy updates each param that the resource's `read` does not return, because it cannot tell whether the param matches config. A param whose difference would replace the resource is assumed to match.
  - The create of a replacement does not take over a resource that has the key of the resource it replaces. A replacement with a generated name has a new name, so this applies to a resource whose key stays the same, such as a Cloudflare Worker. This holds when `find` returns the resource before the create, when the provider reports that the resource exists, and when the lookup of a create with an unknown outcome finds it. Deploy fails, and writes the record of the replaced resource back, so the next deploy replaces it again. The rule does not cover a dependent that the replace deleted because it blocks the delete, which deploy creates again later in the same deploy.
  - Deploy fails the create instead of taking a resource over when the provider assigns the resource's key and its class has no `find`, when `find` finds no resource or several, or when the class has no `read`.
  - When create fails and its outcome is not classified as unknown, deploy writes back the record that it started from, or removes the `creating` record when it started from none. This includes a create that the provider refused because the resource exists, when deploy cannot take the resource over. The create of a replacement then writes back the record of the replaced resource.
  - The orphan sweep and destroy delete the resource of a `creating` record by the key that `find` returns or that the record holds. When `find` finds no resource, or no key is known, they remove only the record, and emit a `skip` event with the reason `not-created` or `key-unknown`.
  - When the `creating` record names another key than config, the resource that the unfinished create may have made under the old key is left in the provider. A class with a key that the provider assigns and no `find`, such as API Gateway's `LambdaIntegration`, is created a second time when a create stops before deploy records it.
  - `awsCreate` in `@notation/aws/resources` takes an `alreadyExists` option. API Gateway's `RouteAuth` and `LambdaIntegration` now wrap their `create` in `awsCreate`, so a `CreateAuthorizer` or `CreateIntegration` call that times out or gets a server error has an unknown outcome, and the `creating` record stays. `LambdaIamRole`, `LambdaFunction`, `LambdaPermission`, `LambdaLogGroup`, `LambdaEventSourceMapping`, `eventBridge.EventBus`, `eventBridge.Rule`, `sqs.Queue`, and API Gateway's `Stage` and `Route` report an existing resource as `ResourceAlreadyExistsError`, as does Cloudflare's `WorkerScript`. A Worker with the same name that already exists in the account is now taken over.
  - API Gateway's `Api` and `RouteAuth` are found by name, `Route` by its route key, `sqs.Queue` by its name, and `LambdaEventSourceMapping` by its function and event source. `LambdaEventSourceMapping`'s `find` leaves out a mapping that is being deleted. `Api`, `LambdaFunction`, `LambdaEventSourceMapping` and `sqs.Queue` are no longer tagged with `notation:create-token` when they are created. A resource that an earlier version created keeps the tag, and deploy does not remove it. The read of an `Api` leaves the tag out of `Tags`, so the tag does not replace the API. `LambdaEventSourceMapping` supports one mapping per function and event source.
  - `LambdaLogGroup` gains a `read`, so deploy takes over a log group with the function's log group name. This covers the log group that Lambda makes when a function first logs, and one that a deleted function left. Its update now sets each changed param with its own API call. Before, a change to `kmsKeyId` or `tags` was sent to `PutRetentionPolicy`.
  - `LambdaLogGroup` reports a failure to set its retention policy, after the log group was made, as `ResourceCreationUnknownError`. The EventBridge rule and `sqs.Queue` check that no resource with the name exists before they create it. When the rule's targets can't be put during create, it deletes the rule, and reports a failed delete as `ResourceCreationUnknownError`. `LambdaRolePolicyAttachment` treats a detached policy as deleted.

  Deploy now generates the AWS names of functions, roles, queues, rules, schedules, event buses and APIs, and config cannot set them.

  - **Breaking:** `lambda()`, `$lambda`, `queue()`, `api()`, `eventBus()`, `rule()`, `schedule()` and `eventBridge.bind(bus).defineRule()` no longer take a `name` option. A resource class carries all of the provider's fields, including the name field, but the reconciler generates the name from the resource ID. There is no override for now. If an exact name is needed later, an override will be added then. `jwtAuthorizer()` keeps its `name`, which is unique only within its API, and a Cloudflare Worker keeps its name.
  - A declaration gets a generated name: `<app>--<stage>--<base>-<instance>`. The base is the resource's state key without its type prefix, in lower case, with each run of characters other than `a-z` and `0-9` turned into one `-`. The instance is 8 random hex characters. For example, `$lambda({ id: "todos" })` is named `my-app--prod--todos-1a2b3c4d`, and its role `my-app--prod--todos-role-5e6f7a8b`. Before, they were named `my-app--prod--todos` and `my-app--prod--todos-role`.
  - Deploy generates Lambda's `FunctionName`, the Lambda role's `RoleName`, SQS's `QueueName`, the `Name` of an EventBridge rule, schedule and event bus, and the `Name` of an API Gateway API. A FIFO queue's generated name ends in `.fifo`. A Cloudflare Worker's name does not change.
  - Deploy generates the name when it first creates the resource, and keeps it in state. Later deploys read the name from state. Deploy writes the name in the `creating` record before it calls the provider, so a deploy that stops during the create finds the resource again under the same name.
  - **A resource that is already in state keeps its name.** An upgrade renames nothing. A resource gets a generated name when deploy next replaces it.
  - A replace still deletes the resource first. The replacement of a resource with a generated name gets a new name. So the replacement of such a queue does not wait for SQS to release the old name.
  - A resource that an earlier version named from its `name` keeps that name when you remove `name`, until deploy next replaces it.
  - `notation plan --json` shows a generated name as `{ "$unknown": "after-apply" }` until the resource exists, and for a resource that deploy replaces. A param that takes the name, such as a role policy's `RoleName` or a rule's `EventBusName`, is unknown until then too. The plan of a replace does not list the name among the changed fields.
  - The infra code can't read a generated name. Read it through an output ref, such as `ordersBus.name`.
  - The constructs no longer check that no two declarations get the same AWS name, because a generated name has its own instance. Two Lambda functions whose ids differ only in case, such as `myFn` and `myfn`, are allowed.
  - A generated name that is too long is cut before the instance. With a long app name and a long stage name, the cut removes the whole id, and such names differ only in the instance.
  - `@notation/resource`: a param's schema item takes `physicalName: PhysicalNameRule`, which has `maxLength` and two new fields. `ending` is a function that takes the resource's params and returns the ending of a generated name, such as `.fifo`. `ending` replaces `requiredEnding`, which is removed, and `physicalName` and `scopedPhysicalName` no longer keep an ending when they shorten a name. `base` is a function that maps the resource ID to the base of a generated name, and without it the base is the whole resource ID. The config type leaves out a param with `physicalName`, and plan and deploy throw when `deriveParams` or untyped config supplies it. Deploy always generates it. `generatedPhysicalName` makes the name. A dependent reads the name through an output ref, because config does not hold it. `scopedPhysicalName` stays the tool for a fixed name on a class without `physicalName`, such as a Cloudflare Worker's.
  - **Breaking:** `deploy` in `@notation/reconciler/durable` takes a required `nameScope: { app, stage }`. `deployApp` in `@notation/core` passes the deployment's app and stage.

  Generated names have these limits:

  - A generated name is only in state. If the state record of a resource with a generated name is lost, other than by a deploy that stopped during the create, the next deploy creates a second resource with a new name, and the first stays in AWS.
  - If the create of a queue ends with an unknown outcome and you then turn `fifo` on, state keeps a name without `.fifo`, and deploy fails until you turn `fifo` off again.

### Patch Changes

- Updated dependencies [3628aa5]
- Updated dependencies [19036ae]
- Updated dependencies [e41a52e]
  - @notation/resource@0.19.0
  - @notation/core@0.19.0
  - @notation/std@0.19.0
  - @notation/utils@0.19.0

## 0.18.0

### Patch Changes

- Updated dependencies [968e03d]
  - @notation/resource@0.18.0
  - @notation/core@0.18.0
  - @notation/std@0.18.0
  - @notation/utils@0.18.0

## 0.17.0

### Minor Changes

- ce76cd5: A runtime module declares the Lambda function that it deploys as, next to the function's code (RFC 0015). The code is written with Lambda's own API, and the module exports `handler`.

  ```ts
  import { $lambda, sqs, type LambdaHandler } from "@notation/aws/lambda";
  import { ordersQueue, refundsQueue } from "../infra/orders";

  export const lambda = $lambda({
    id: "process-orders",
    event: () => sqs.bind(ordersQueue, { batchSize: 5 }),
    policy: () => [refundsQueue.grant(["SendMessage"])],
    env: () => ({ REFUNDS_QUEUE_URL: refundsQueue.url }),
  });

  export const handler: LambdaHandler<typeof lambda> = async (event) => {
    for (const record of event.Records) {
      const { body: order } = await lambda.decode(record);
    }
  };
  ```

  - `$lambda` in `@notation/aws/lambda` declares the function. It takes `id`, `name`, `event`, `env`, `policy`, `runtime`, `timeout` and `memory`.
  - `event` names the AWS service that sends the event. Each service has a function-led form, which makes the resource from the declaration, and an infra-led form, which infra wires: `sqs.bind(queue)` or `sqs.schema(schema)`, `apiGateway.bind(api).defineRoute({ method, path, schema, auth })` or `apiGateway.schema(body)`, and `eventBridge.defineSchedule({ id, schedule })` or `eventBridge.schema(null)`. A schema is any Standard Schema, and every event form has one. An infra-led form always takes a schema argument: `sqs.schema()` and `apiGateway.schema()` take a schema, and `apiGateway.schema(null)` declares a function whose requests have no body. The `schema` option of `defineRoute()` is required in the same way, with `schema: null` for no body. `eventBridge.schema()` takes only `null` for now, as a scheduled event has no detail to validate. The event kinds are `sqs`, `apiGateway`, `apiGateway-jwt` and `eventBridge`.
  - `queue()` takes a required `schema`, so `decode()` validates every SQS message. `queue({ id })` with no schema is a type error, and it throws when infra runs. A queue that takes any JSON body declares a schema such as `v.unknown()`, and `body` is the parsed JSON as `unknown`. Import the schema from a shared module (`files.shared`), as the function loads it.
  - `sqs` is an object with two methods, and it can't be called. `sqs.bind(queue, options)` maps the queue to the function, and `decode()` validates each message with the queue's schema. The options are `batchSize` and `maximumBatchingWindow`. `sqs.schema(schema)` declares a function that receives SQS messages from queues that infra maps to it with `eventSourceMapping()`, and `decode()` validates each message with `schema`.
  - `apiGateway.bind(api).defineRoute()` makes the route when the declaration is built. In the runtime build, the API becomes `{}` and an authorizer in `auth` becomes `{ claims }`. `router()` throws for such a declaration.
  - `jwtAuthorizer({ id, api, issuer, audience, scopes, claims })` in `@notation/aws/api-gateway` declares a JWT authorizer, which owns its API Gateway authorizer. `router(api).withAuthorizer(authorizer)` replaces `withJWTAuthorizer(config)`, and `JWTAuthorizerConfig` and `NO_AUTH` are removed. The routes of `withAuthorizer()` accept only a declaration with `apiGateway.schema(body).authSchema(claims)`, and check that its claims schema is the authorizer's, as an object at runtime and as a type. An authorizer with no claims schema accepts any. `.authSchema()` with no claims schema accepts any authorizer. A plain router's routes accept only a declaration with no `.authSchema()`.
  - `apiGateway.schema(body)` returns an event of the kind `apiGateway`. Its `authSchema(claims?)` method returns the event of the kind `apiGateway-jwt`.
  - `eventBridge.defineSchedule()` makes the rule and the permission when the declaration is built. `schedule()` throws for such a declaration.
  - `env` binds values by name. Deploy sets each one as an environment variable of the function. `lambda.env()` returns them, typed by name, and throws when one is not set. `env` must return an object literal with no spread or computed keys.
  - `lambda.decode(item)` parses the JSON body of an SQS record or an API Gateway request, and validates it with the event's schema. A request body is decoded from base64 if `isBase64Encoded` is set, then parsed as JSON, and the schema validates the parsed value. A body that is not JSON throws a `DecodeError`, so a route that takes text declares a string schema, and the client sends the text as a JSON string. Form and binary bodies are not supported yet. With a body schema, an empty body is validated as `undefined`. With a body schema of `null`, `body` is `undefined`, and a request with a body throws a `DecodeError`. It returns the item with `body` decoded, typed from the item that it receives. For a request through a JWT authorizer, it also returns the JWT claims as a top-level `claims` field, validated with the claims schema, or typed as `JwtClaims` with no claims schema. It leaves `requestContext` as API Gateway sent it, and the handler's event types the claims there as the loose `JwtClaims`. It throws a `DecodeError` when the body or the claims are not valid. The error's `part` is `"body"` or `"claims"`, and the claims are checked first.
  - `policy` adds statements to the function's role.
  - `LambdaHandler<typeof lambda>` types the handler from the event, and `LambdaEnv<typeof lambda>` types the bound variables.
  - `queue.consume()` is removed. Declare the function with `event: () => sqs.bind(queue)`, or map the queue in infra with `eventSourceMapping({ source: queue, target: () => lambda, batchSize })` from `@notation/aws/lambda`.
  - Infra wires the declaration as a function: `eventSourceMapping({ source, target: () => lambda })`, `router(api).get("/todos", () => lambda)` and `schedule({ id, schedule, target: () => lambda })`. A Lambda group from `lambda()` is passed as it is. The wiring runs when infra has finished loading, so a runtime module and the infra that wires it can import each other. `eventSourceMapping()`, `route()`, the router methods and `schedule()` return nothing.
  - Wiring a declaration whose event doesn't match fails: a queue needs an `sqs` Lambda, a route an `apiGateway` Lambda, and a schedule an `eventBridge` Lambda. A Lambda without `event` can be wired to any of them.
  - `eventSourceMapping()` fails for a declaration that maps a queue itself with `sqs.bind(queue)`, and for a declaration with `sqs.schema(schema)` when the queue's schema is another object than `schema`. `eventSourceMapping()` also takes a declaration with `sqs.schema()` only if its schema has the type of the queue's schema, so a mismatch is a type error. A declaration with no `event`, and a Lambda group from `lambda()`, can read any queue.
  - `schedule()` takes `target` in place of `handler`, and the rule sends the EventBridge event unchanged.
  - `APIGatewayJWTProxyEventV2<Claims>` in `@notation/aws/lambda` keeps the whole request context, and `TypedClaimsOverride` is removed.
  - The runtime build resolves `@notation/aws/lambda` to an entry without infra code, through the `notation-runtime` export condition.
  - Lambda IDs are 1 to 64 letters, digits, hyphens or underscores. `lambda()` takes `timeout` and `memory`, and `handler` defaults to `"handler"`.
  - `@notation/aws` recognises a Lambda group by a symbol, not by `instanceof`, so a group from another installed copy of the package passes its checks.
  - `LambdaFunction` in `@notation/aws/resources` collects `Environment.Variables` from several contributors. The deploy fails if the variables are over Lambda's 4 KB limit, and the error names the function.
  - `declaredIn` and `getDeclaredIn` in `@notation/resource` record and read the module of a declaration.

- 0da62b4: EventBridge rules can now send the events on an event bus to a Lambda function, and `eventBridge.schema()` takes a schema for the event's detail.

  ```ts
  import {
    $lambda,
    eventBridge,
    type LambdaHandler,
  } from "@notation/aws/lambda";
  import { ordersBus } from "infra/orders";
  import { OrderPlaced } from "shared/schema";

  export const lambda = $lambda({
    id: "fulfil-order",
    event: () =>
      eventBridge.bind(ordersBus).defineRule({
        id: "order-placed",
        pattern: { source: ["shop"], "detail-type": ["OrderPlaced"] },
        schema: OrderPlaced,
      }),
  });

  export const handler: LambdaHandler<typeof lambda> = async (event) => {
    const { detail: order } = await lambda.decode(event);
  };
  ```

  - `eventBus({ id, name })` in `@notation/aws/event-bridge` declares a custom event bus, named `<app>--<stage>--<id>`. `defaultEventBus()` returns the account's default bus, which Notation reads and never changes or deletes. Each call returns the same bus. Both have the output refs `arn` and `name`, and `grant(["PutEvents"])`. In a function, the runtime build replaces a bus with `{}`. Changing a bus's `name` replaces the bus: deploy deletes the rules on it, replaces the bus, and creates the rules again. Other resources that depend on the bus, such as a function whose `env` holds the bus's name, are updated in place. This also works when the same deploy removes the last rule in code: deploy loads the class of the old rule from the provider package that its state record names.
  - `eventBridge.bind(bus).defineRule({ id, name, pattern, schema, enabled, retry })` makes a rule on the bus that sends the events that match `pattern` to the function, and the permission that lets the rule invoke it. `rule({ id, name, pattern, enabled, retry, bus, target })` makes the same rule from infra, for a declaration with `eventBridge.schema(schema)`, a declaration with no event, or a Lambda group. `rule()` takes no schema, as the function's declaration names it. `rule()` throws for a declaration with `eventBridge.schema(null)`, and for a declaration that makes its own rule.
  - `schema` is required in `defineRule()`. A rule whose events can have any detail declares a schema such as `v.unknown()`. A pattern with no fields throws.
  - `enabled: false` disables the rule. `retry: { maxAttempts, maxEventAge }` sets the target's retry policy.
  - No two EventBridge rules or schedules in a deployment can have the same AWS name, even on different buses.
  - `eventBridge.schema(schema)` declares a function that receives the events of rules that infra makes. `eventBridge.schema(null)` still declares a function that receives scheduled events. `schedule()` throws for a declaration with a detail schema, and TypeScript rejects it.
  - `decode(event)` validates the event's `detail` with the schema, and returns the event with `detail` typed as the schema's output. A `DecodeError` for the detail has the `part` `"detail"`. A function of scheduled events still has no `decode()`.
  - `LambdaHandler<typeof lambda>` types the event of a rule as `EventBridgeEvent<string, unknown>`.
  - `EventBridgeRuleEvent<S>` is the event type of `eventBridge`. `EventBridgeScheduleEvent` is now `EventBridgeRuleEvent<null>`, and has `schema: null`. `ScheduleConfig.target` is a `ScheduleTarget`, which is `RuleTarget<null>`.
  - `@notation/aws/resources` adds `eventBridge.EventBus` and `eventBridge.DefaultEventBus`. `eventBridge.EventBridgeRule` takes a `State`, and an optional `eventBus` dependency, and blocks the delete of an `EventBus`. It sends and reads `EventPattern` in compact JSON, so a pattern that config holds in another layout is not reported as drift.

- 5c0470c: Lambda functions no longer reserve concurrency by default. `$lambda()` and `lambda()` take a `concurrency` option, which adds a `lambda.LambdaFunctionConcurrency` resource that sets the function's reserved concurrency. Versions after `@notation/aws.iac` 0.5.0 applied no reservation, so their functions need no action. A function first deployed by 0.5.0 or earlier keeps a reserved concurrency of 1 until you remove it with `aws lambda delete-function-concurrency`. The deploy role needs `lambda:PutFunctionConcurrency`, `lambda:DeleteFunctionConcurrency` and `lambda:GetFunctionConcurrency` only for functions that set `concurrency`.
- 99baac9: `@notation/aws/resources` adds `lambda.LambdaPermission`, a statement in a function's resource policy that lets a service invoke the function. It replaces `lambda.LambdaApiGatewayV2Permission` and `eventBridge.LambdaEventBridgeRulePermission`, which are removed with their `Schema`, `Dependencies` and `Instance` types.

  - `LambdaPermission` takes `Action`, `Principal` (a service, such as `events.amazonaws.com`) and an optional `SourceArn`, and depends on the function.
  - Its `StatementId` comes from its resource ID. An ID that has characters other than letters, digits, `-` and `_`, or that is longer than 100 characters, ends in a hash of the full ID.
  - `read` finds the statement with `GetPolicy`, so deploy detects a statement removed outside Notation.
  - The API Gateway API resource has a new output, `ExecuteApiSourceArn`.
  - In `@notation/aws`, API routes, schedules and EventBridge rules use `LambdaPermission`.
  - State written by an earlier version is not supported. Its permission records have the removed types under the IDs that `LambdaPermission` now uses. Destroy the stack with the earlier version before you upgrade.

- 8839f28: `resource.outputValue(key)` is now `resource.outputRef(key)`. It returns an object that names a resource and one of its outputs, and does not hold the output, so the old name was misleading. The exports from `@notation/resource` are renamed to match:

  - `OutputValue` is now `OutputRef`.
  - `OutputValueStringError` is now `OutputRefStringError`.
  - `isOutputValue`, `containsOutputValue` and `resolveOutputValues` are now `isOutputRef`, `containsOutputRef` and `resolveOutputRefs`.

- a7f5459: `json` is removed from `@notation/aws/lambda.fn`. An API handler can return a plain value, such as an object or an array, and API Gateway sends it as a JSON body with status 200. `ApiGatewayResult` from `@notation/aws/lambda` types what an API handler returns.
- e4f4157: `resource()` now requires `provider`, the name of the package that exports the resource class. Each state record stores it, so that deploy and destroy can delete a record whose type is no longer in code.

  ```ts
  const queue = resource<QueueSchema>({
    type: "aws/sqs/Queue",
    provider: "@notation/aws/resources",
  });
  ```

  This breaks every resource class outside this repository: a class without `provider` fails type checking.

  - A provider is a package or a package subpath that exports resource classes, or namespaces of them. Its entry has a `default` condition in `exports`, so that it can be resolved with `require` conditions. `@notation/aws/resources` and `@notation/std/resources` do both.
  - `planApp`, `deployApp` and `destroyApp` in `@notation/core` load the provider packages of the state records whose type has no class in code. A package that can't be resolved or that throws on import is skipped with a `reconciler.provider.load-failed` warning, and its records stay in state.
  - Before, an orphan whose type was no longer in code was left in place. Deploy now deletes it through the class of its provider package. This removes the limit on renaming an EventBridge bus in the deploy that removes its last rule.
  - A resource whose ID is that of a state record of another type fails plan, deploy and destroy with `ResourceTypeChangedError`, before any change. A provider that changes a resource's type must give it a new ID.
  - State written by an earlier version is not supported, as its records have no `provider`. Destroy the stack with the earlier version before you upgrade.

- 73e7ace: Every resource that you declare takes a required `id`, as `$lambda` and `lambda()` already do. The `id` keys the resource in state, and Notation builds the AWS name from it.

  ```ts
  const ordersQueue = queue({ id: "orders", schema: Order });
  const userApi = api({ id: "user-api" });
  const userAuth = jwtAuthorizer({
    id: "user-auth",
    api: userApi,
    issuer,
    audience,
  });
  schedule({ id: "nightly", schedule: rate(1, "day"), target: () => lambda });
  ```

  - `queue()`, `api()`, `schedule()` and `eventBridge.defineSchedule()` take `id` in place of `name`. `jwtAuthorizer()` takes a new required `id`.
  - An `id` has 1 to 64 letters, digits, hyphens or underscores, and must be a string literal. TypeScript reports an `id` that breaks the rule, and the function throws on one when infra runs. `NameSafe` and `isNameSafe` check the rule. `LAMBDA_ID_MAX_LENGTH` is renamed `ID_MAX_LENGTH`.
  - A queue, an API, an authorizer, a schedule and a Lambda function take an optional `name`, which replaces the `id` in the AWS name. The `<app>--<stage>--` prefix stays, so `queue({ id: "orders", name: "order-events" })` is named `<app>--<stage>--order-events`. A function's `name` sets only the function's name, and its role keeps the name from the `id`. A `name` has the same characters as an `id`.
  - A FIFO queue no longer needs `.fifo` in its name. Notation adds `.fifo` to the AWS name of a queue with `fifo: true`.
  - An authorizer's state key is its API's `id` and its own `id`, such as `api-authorizer:todo-api:user-auth`, not a hash of its issuer and audience. Two APIs can each have an authorizer with the same `id`. Changing the issuer or audience updates the authorizer in place. Two authorizers on one API with the same issuer and audience are allowed when their IDs differ. In AWS, the authorizer is named after its `id`, or its `name`, with no prefix, because its API's name has the prefix already. The old AWS name was `${apiId}_jwt_<hash>`, and the new one is `name ?? id`, so the next deploy replaces each existing authorizer.
  - Every state key changes. A resource's state key is now a type prefix and the IDs that the resource belongs to, joined with `:`, such as `lambda:orders`, `lambda:orders:role`, `sqs-queue:orders`, `sqs-mapping:orders:process-orders`, `api:todo-api`, `api-route:todo-api:GET /todos`, `api-integration:todo-api:todos`, `api-authorizer:todo-api:user-auth` and `eventbridge-rule:nightly`. Before, keys such as `orders-queue` and `todo-api-GET-/todos` joined IDs with `-`, so an API and a Lambda with the same `id` got the same key, and queue `a` with Lambda `b-c` got the same mapping key as queue `a-b` with Lambda `c`. An `id` can't contain `:`, so keys can no longer collide. State from an earlier version doesn't match the new keys: destroy a deployment with the earlier version before you upgrade, or expect the next deploy to try to create every resource again.
  - Two Lambda functions, two queues or two EventBridge rules in one deployment can't have the same AWS name, and two authorizers of one API can't either. For example, `$lambda({ id: "a", name: "b" })` and `$lambda({ id: "b" })` both name a function `<app>--<stage>--b`. Infra throws when it runs, and the error names both declarations. An invalid `name` or a duplicate `id` of a `$lambda` is reported as coming from `$lambda`, not `lambda()`.
  - A Lambda permission's `StatementId` is `apigateway-<api id>` for an API, and `events-<rule name>` for an EventBridge rule. Before, a function routed from two APIs, or on two schedules, got two statements with the same ID, and `AddPermission` failed.

- 1cce9df: The AWS resource classes move from `@notation/aws.iac` to `@notation/aws/resources`. The standard resource classes move from `@notation/std.iac` to `@notation/std/resources`. `@notation/aws.iac` and `@notation/std.iac` are no longer published.

  ```ts
  import { lambda, sqs } from "@notation/aws/resources";
  import { fs } from "@notation/std/resources";
  ```

  - A provider is a package or a package subpath, such as `@notation/aws/resources`. Deploy and destroy register each resource class among the entry's exports and among the values of each exported namespace, if the class declares that provider. Other exports are ignored.
  - A provider name can contain only letters, digits, `_`, `.`, `~` and `-`, with `@` before a scope and `/` between segments. A segment can't start with a dot.
  - `resourceClasses` is removed from both packages, and `resourceClassesIn` is removed from `@notation/resource`.
  - `@notation/aws/shared` is removed. The handler types, such as `ApiGatewayHandler`, `SqsHandler` and `APIGatewayJWTProxyEventV2`, are exported from `@notation/aws/lambda`. `AwsResourceGroup` is no longer exported.

- 5b4d14c: `queue()` takes a dead-letter queue, a message size and the FIFO settings, and SQS mappings can report failed messages and limit concurrency.

  ```ts
  export const orderDeadLetterQueue = queue({
    id: "orders-dlq",
    schema: DeadLetter,
  });

  export const orderQueue = queue({
    id: "orders",
    schema: Order,
    deadLetterQueue: { queue: orderDeadLetterQueue, maxReceiveCount: 3 },
  });

  export const lambda = $lambda({
    id: "orders",
    event: () => sqs.bind(orderQueue, { reportBatchItemFailures: true }),
  });
  ```

  - `deadLetterQueue: { queue, maxReceiveCount }` sets the queue's `RedrivePolicy`. `queue` is a queue from `queue()`, which then deploys first, or the ARN of a queue that Notation doesn't manage. `queue()` throws when one queue is FIFO and the other is standard. Removing `deadLetterQueue` removes the policy.
  - `maximumMessageSize` sets `MaximumMessageSize`. Removing it sets the queue back to 1,048,576 bytes.
  - `contentBasedDeduplication`, `deduplicationScope` and `fifoThroughputLimit` set the FIFO attributes of the same names. `queue()` throws when a standard queue sets one of them, and when `fifoThroughputLimit: "perMessageGroupId"` comes without `deduplicationScope: "messageGroup"`. Removing one sets it back to the SQS default.
  - **Breaking:** the mapping option `maxBatchingWindow` is now `maximumBatchingWindow`, to follow the AWS name `MaximumBatchingWindowInSeconds`. Rename it in each `sqs.bind()` and `eventSourceMapping()` call.
  - `sqs.bind()` and `eventSourceMapping()` take `reportBatchItemFailures`, `maximumConcurrency` and `enabled`. `reportBatchItemFailures: true` turns on `ReportBatchItemFailures`, so Lambda reads `{ batchItemFailures }` from the handler's result. For `sqs.bind()`, `LambdaHandler` allows that result only when the option is `true`. `maximumConcurrency` sets the mapping's `ScalingConfig`. `enabled: false` pauses the mapping. Removing an option sets the mapping back to the Lambda default.
  - In `@notation/aws/resources`, `sqs.Queue` takes `MaximumMessageSize`, `RedrivePolicy`, `RedriveAllowPolicy`, `ContentBasedDeduplication`, `DeduplicationScope` and `FifoThroughputLimit`. `lambda.LambdaEventSourceMapping` takes `FunctionResponseTypes` and `ScalingConfig`.

- 121442b: Notation identifies a deployment by its app and its stage (RFC 0005). You can deploy one codebase to several stages.

  A project needs a `notation.config.ts`:

  ```ts
  import { defineConfig } from "@notation/core/config";

  export default defineConfig({
    app: "my-app",
    entry: "infra/api.ts",
    defaultStage: "dev",
  });
  ```

  - The app and stage names have 1 to 32 characters from `a-z`, `0-9` and `-`. They can't start or end with `-`, or contain `--`.
  - CLI commands take no entry path: `notation deploy --stage prod`.
  - Without `--stage`, a command uses `defaultStage`. If neither is set, the command fails.
  - `--config <path>` chooses a config file. Use one config for each entry point.
  - `watch` exits when the config file changes.
  - `--execution-id` reads the stage from the execution, so `notation deploy --execution-id <id>` resumes a deploy to any stage. The command prints this resume command with the execution ID.
  - The state key is `<app>:<stage>`.
  - AWS names are `<app>--<stage>--<id>`, such as `my-app--prod--todos-getTodos`. If a name is longer than AWS allows, Notation cuts it and ends it with an 8-character hash. Notation does not change a name that you set directly on an `@notation/aws/resources` resource, such as `QueueName`.
  - Lambda IDs can have up to 64 characters, up from 59.

  API changes:

  - `deployApp`, `planApp` and `destroyApp` take `deployment: { app, stage, entryPoint }` in place of `entryPoint`.
  - `NodeDurableRuntime` takes `deployment: { app, stage }` in place of `deploymentId`.
  - `loadProject()` returns `{ config }`. `setConfigFile(path)` chooses the config file, `configPath()` returns it, and `projectRoot()` returns its directory.
  - `resolveDeployment`, `resolveDeploymentIdentity` and `resolveEntryPoint` resolve a deployment from a loaded project. `resolveDeploymentId` returns its state key.
  - `readExecutionDeployment(executionId)` returns the app and stage saved with an execution. `resolveDeployment(project, { execution })` takes the stage from it. `parseDeploymentId` reads a state key back into its app and stage.
  - `collectResourceGraph(evaluate, { scope })` and `getResourceGraph(entryPoint, scope?)` take the app and stage. `physicalName` and `scopedPhysicalName` in `@notation/resource` build the AWS names.

- 6cec012: Every schema item has a required `value` validator (RFC 0006). It can be any Standard Schema, such as a valibot, Zod, ArkType or Effect schema. The engine calls only `~standard.validate`.

  ```ts
  MaxSessionDuration: {
    propertyType: "param",
    presence: "optional",
    value: v.number(),
  },
  ```

  The validator's output type is the field's type, and TypeScript checks it against the API schema's type for the field. `value` replaces `valueType`, and `typed` is removed.

  The engine validates config when a resource is declared, known params at plan, known params before deploy changes anything, each resource's full params just before its operation, and every `create` and `read` result. An invalid value raises `ValueValidationError`, which names the resource, the field and the call site that declared the resource. A malformed read fails the plan or deploy. A value that holds an unknown, such as a policy document with one output ARN, is validated with the unknown in place, and only the issues that the unknown could cause are dropped.

  The engine also raises `SchemaStructureError` when params hold a field that is not a param, when `create` returns a field that is not computed, when params leave out a required param, or when a required computed field is missing after create or update. A later deploy that finds the output missing from the record reads the resource again, and fails while the output is still missing.

  The resources in `@notation/aws/resources` now reject values that AWS would reject: a value not in the SDK's list for an enum field, an SQS queue attribute outside its range, a `TimeoutInMillis` that is not an integer, and a role policy document that does not follow the IAM policy grammar. `InvocationType` is removed from `LambdaApiPermission` and `LambdaEventBridgeRulePermission`, because `AddPermission` does not accept it and the SDK dropped it.

  Known limit: string-union fields are checked against the SDK's list of values. A value that AWS adds after the pinned SDK version, such as a new Lambda runtime, fails validation. A read that returns such a value fails the plan. It also fails every deploy of the stack, including a deploy with no changes, because drift detection reads each unchanged resource. This lasts until the SDK is bumped, or until RFC 0009 makes malformed reads recoverable. Destroy still works, because delete does not read.

### Patch Changes

- ae3d823: The packages are built with tsdown instead of tsup. The entry points and their types are at the same paths. Shared code sits in chunks with different names, and imports of Node built-ins keep their `node:` prefix. The `@notation/aws` entry points now share chunks instead of each bundling its own copy, so they share module state.
- f490162: `perCollection(key, create)` keeps one value for each resource graph that is being collected, so that two graphs collected in one process don't see each other's declarations. It returns `undefined` when no graph is being collected. `@notation/aws` now keeps its claimed AWS names and the default event bus with it. `@notation/cloudflare` uses it too.
- 3fefade: `@notation/aws`, `@notation/std`, `@notation/resource` and `@notation/utils` declare `"sideEffects": false`. A bundler can now drop these packages from a Lambda bundle when the runtime code doesn't use them.

  `@notation/aws/resources` constructs each AWS SDK client when it is first used, not when the module loads. `@notation/aws/resources` and `@notation/std/resources` import the project path helpers from the new `@notation/core/paths` subpath, so they no longer load the deploy engine, esbuild, pino and yieldstar.

  The starter template sets `"types": ["node"]` and installs `@types/node`. It used to get the Node types through `@notation/core`.

- Updated dependencies [ae3d823]
- Updated dependencies [614ce3f]
- Updated dependencies [ce76cd5]
- Updated dependencies [ce76cd5]
- Updated dependencies [d93d65a]
- Updated dependencies [d00b769]
- Updated dependencies [9d669fc]
- Updated dependencies [35206ce]
- Updated dependencies [8839f28]
- Updated dependencies [f490162]
- Updated dependencies [e9da750]
- Updated dependencies [e4f4157]
- Updated dependencies [f490162]
- Updated dependencies [7eb8766]
- Updated dependencies [1cce9df]
- Updated dependencies [ce76cd5]
- Updated dependencies [3fefade]
- Updated dependencies [ce76cd5]
- Updated dependencies [121442b]
- Updated dependencies [4776f9f]
- Updated dependencies [6cec012]
- Updated dependencies [f490162]
  - @notation/core@0.17.0
  - @notation/resource@0.17.0
  - @notation/std@0.17.0
  - @notation/utils@0.17.0

## 0.16.0

### Minor Changes

- 19a9d2e: SQS queues:

  - `queue({ name })` from `@notation/aws/sqs` creates a queue, with `arn` and `url` output values.
  - `queue.consume(handler)` invokes a function with the queue's messages. It grants the function's role read access and creates an event source mapping.
  - `queue.grant(actions)` returns a policy statement for the queue.

  Lambda:

  - A Lambda group's `policy` is an inline role policy that other code adds statements to. The group creates it the first time code reads `policy`.
  - A Lambda group exposes its `role`.
  - `Environment` is collected and merged key by key.

  `@notation/aws.iac` adds `lambda.LambdaRolePolicy`, `lambda.LambdaEventSourceMapping` and `sqs.Queue`.

- 5ed5981: Routes on one API with the same JWT issuer and audience share one authorizer instead of one authorizer per route. The authorizer ID changes from `<route id>-<api>-authorizer` to `<api>-jwt-authorizer-<hash>`, and its name from `<api>_<method>_<path>_authorizer` to `<api>_jwt_<hash>`. On the first deploy after the upgrade, each API creates the shared authorizer, points its routes at it and deletes the per-route authorizers. An API that already has 10 authorizers fails the create, because the old authorizers are deleted after it. Ask AWS Support to raise the quota for that API before the upgrade.

### Patch Changes

- Updated dependencies [19a9d2e]
- Updated dependencies [19a9d2e]
- Updated dependencies [7d01d51]
  - @notation/aws.iac@0.16.0
  - @notation/resource@0.16.0
  - @notation/std.iac@0.16.0

## 0.15.0

### Minor Changes

- bddd9f8: `ResourceGroup.dependencies` and the `dependencies` option of `ResourceGroupOptions` have been removed. Nothing read them, and they could disagree with the actual graph. Edges between groups follow from the dependencies of the resources they contain, since each resource records its group.
- 83f0de1: `ResourceGroup` now takes its config as its own argument: `super(type, id, config)`. Previously, every key except `id` and `dependencies` was collected into `group.config`, so a config with its own `id` or `dependencies` key lost it to the group.

  `ResourceGroup` and `AwsResourceGroup` take an optional type parameter for the config, so `group.config` is typed. `LambdaGroup`, `ApiGroup` and `ScheduleGroup` use it, and `LambdaGroup.config` is now the `LambdaConfig` itself rather than `{ config: LambdaConfig }`.

- 16a0209: Lambda functions now need an explicit, name-safe `id`. Notation no longer derives one from the handler name and a hash of the code's file path.

  - `lambda()` requires `id`. It must be name-safe: 1 to 59 letters (`A-Z`, `a-z`), digits, hyphens or underscores. These are the characters AWS allows in Lambda function names, and 59 leaves room for the `-role` suffix in the 64-character IAM role name. TypeScript rejects string literals that break the rule and values typed as plain `string`. At runtime, `lambda()` throws an error that names the bad ID.
  - The `config` export of a `.fn.ts` file requires `id`. Each handler gets the ID `<id>-<handler>`, which must also be name-safe. Compilation fails if `id` is missing or the resulting ID isn't name-safe.
  - Declaring two Lambda functions with the same ID in one deployment throws. IDs that differ only in case also clash, because IAM role names ignore case.
  - `@notation/aws/lambda` exports `NameSafe`, `isNameSafe` and `LAMBDA_ID_MAX_LENGTH`, and `@notation/resource` exports `getActiveResourceCollection`.

- b290eb1: Resources and resource groups take their ID as their first argument, ahead of their options:

  ```ts
  // before
  new LambdaIamRole({ id: "todos-role", config: { RoleName: "todos-role" } });
  super("Lambda", { id: config.id, config });

  // after
  new LambdaIamRole("todos-role", { config: { RoleName: "todos-role" } });
  super("Lambda", config.id, config);
  ```

  - A resource's options can be left out when neither `config` nor `dependencies` has a required property: `new TestResource("a")`.
  - `ResourceGroup.addOnce` takes the ID separately: `group.addOnce(LambdaIntegration, id, { dependencies })`.
  - `ResourceOpts` no longer includes `id`.
  - `ResourceGroupOptions` is removed.

  The `@notation/aws` functions, such as `lambda({ id, ... })`, still take an object.

- 7a90e6b: Resource groups now have stable string IDs. Previously, a group's ID was its position in the graph, so adding a group shifted the IDs of every group declared after it, and groups built outside a graph all had the ID `-1`.

  - `ResourceGroup` requires an `id`, a string that must be unique among groups of the same type. Declaring two groups with the same type and ID in one graph throws.
  - `LambdaGroup` uses the lambda's `id`, `ApiGroup` the API's `name`, `RouteGroup` `<api id>-<method>-<path>` and `ScheduleGroup` the schedule's `name`.
  - `ResourceGroup`'s `type`, `id`, `config` and `resources` are read-only.
  - Resources record their group as `resource.group`, a `{ type, id }` pair, or `null` if they are in no group. This replaces `groupId` and `groupType`, in memory and in persisted state. `@notation/resource` and `@notation/core` export the pair's type as `ResourceGroupRef`.
  - The dashboard labels groups by type and ID, such as `Lambda get-todos`, instead of by position.

  State written by earlier versions still loads, deploys and destroys. Its records keep `groupId` and `groupType` until their resource is next created or updated, and the dashboard lists them as ungrouped until then.

- 6508511: Resource groups now expose their key resources as typed fields: `ApiGroup.api`, `LambdaGroup.fn`, `RouteGroup.route` and `ScheduleGroup.rule`. `api()`, `lambda()`, `route()` and `schedule()` return these classes, and route and schedule handlers are typed as `LambdaGroup`.

  `ResourceGroup.findResource` has been removed. Use the typed fields instead.

  `ResourceGroup.addOnce` adds a resource unless the group already has one with the same ID, and returns the one the group holds. Use it for resources that bind two others, such as an API integration, which several call sites may create.

  Two bugs are fixed:

  - When several APIs target the same Lambda function, each API now gets its own integration and invoke permission. Previously, every API reused the first API's integration, and the other APIs had no permission to invoke the function.
  - When several schedules target the same Lambda function, each schedule now gets its own invoke permission. Previously, only the first schedule got one, so the other schedules could not invoke the function.

### Patch Changes

- Updated dependencies [bddd9f8]
- Updated dependencies [18c2b4c]
- Updated dependencies [91806d0]
- Updated dependencies [41f2a02]
- Updated dependencies [83f0de1]
- Updated dependencies [16a0209]
- Updated dependencies [b290eb1]
- Updated dependencies [4fe4451]
- Updated dependencies [f150ec6]
- Updated dependencies [7a90e6b]
- Updated dependencies [6508511]
- Updated dependencies [6943418]
  - @notation/resource@0.15.0
  - @notation/aws.iac@0.15.0
  - @notation/std.iac@0.15.0

## 0.14.0

### Patch Changes

- Updated dependencies [9afdb3c]
  - @notation/resource@0.14.0
  - @notation/aws.iac@0.14.0
  - @notation/std.iac@0.14.0

## 0.13.0

### Minor Changes

- b7119a8: Add durable Yieldstar 0.5.0 deploy and destroy workflows, a resident Node SQLite runtime for CLI execution, versioned event streams, backend-neutral dashboard state, and compiled infrastructure graphs.

### Patch Changes

- Updated dependencies [b7119a8]
- Updated dependencies [f7e9186]
  - @notation/aws.iac@0.13.0
  - @notation/resource@0.13.0
  - @notation/std.iac@0.13.0

## 0.12.0

### Patch Changes

- Updated dependencies
  - @notation/core@0.12.0
  - @notation/aws.iac@0.12.0
  - @notation/std.iac@0.12.0
  - @notation/resource@0.12.0

## 0.11.1

### Patch Changes

- Hide large buffers from state file
- Updated dependencies
  - @notation/aws.iac@0.11.1
  - @notation/core@0.11.1
  - @notation/std.iac@0.11.1

## 0.11.0

### Minor Changes

- 5dcb935: Support alternative runtimes

### Patch Changes

- Updated dependencies [5dcb935]
  - @notation/aws.iac@0.11.0
  - @notation/core@0.11.0
  - @notation/std.iac@0.11.0

## 0.10.0

### Minor Changes

- Fix package versions

### Patch Changes

- Updated dependencies
  - @notation/aws.iac@0.10.0
  - @notation/core@0.10.0
  - @notation/std.iac@0.10.0

## 0.7.1

### Patch Changes

- Updated dependencies
  - @notation/core@0.6.1
  - @notation/aws.iac@0.6.1
  - @notation/std.iac@0.6.1

## 0.7.0

### Minor Changes

- Support externally managed lambda modules

### Patch Changes

- Updated dependencies
  - @notation/aws.iac@0.6.0
  - @notation/std.iac@0.6.0

## 0.6.0

### Minor Changes

- 2a6fc59: Add optional JWT authorizer config to route resource

### Patch Changes

- Updated dependencies [2a6fc59]
  - @notation/aws.iac@0.5.0
  - @notation/std.iac@0.5.0
  - @notation/core@0.6.0

## 0.5.3

### Patch Changes

- Fix updating std.zip resource
- Updated dependencies
  - @notation/aws.iac@0.4.3
  - @notation/core@0.5.1
  - @notation/std.iac@0.4.3

## 0.5.2

### Patch Changes

- Fix types

## 0.5.0

### Minor Changes

- 5debdd1: Show deployed resource state in dashboard

### Patch Changes

- Updated dependencies [5debdd1]
  - @notation/core@0.5.0
  - @notation/aws.iac@0.4.2
  - @notation/std.iac@0.4.2

## 0.4.1

### Patch Changes

- Removed dev artifacts from dist
- Updated dependencies
  - @notation/aws.iac@0.4.1
  - @notation/core@0.4.1
  - @notation/std.iac@0.4.1

## 0.4.0

### Minor Changes

- Stateful deployments

### Patch Changes

- Updated dependencies
  - @notation/aws.iac@0.4.0
  - @notation/core@0.4.0
  - @notation/std.iac@0.4.0

## 0.3.1

### Patch Changes

- Updated dependencies [b75f89b]
  - @notation/core@0.3.1
  - @notation/aws.iac@0.3.1
  - @notation/std.iac@0.3.1

## 0.3.0

### Minor Changes

- Prepare for release

### Patch Changes

- Updated dependencies
  - @notation/aws.iac@0.3.0
  - @notation/core@0.3.0
  - @notation/std.iac@0.3.0
