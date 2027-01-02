---
"@notation/aws": minor
---

Add 18 AWS resources. All are Untested, and none has a Blood version.

- API Gateway, in `apiGateway` of `@notation/aws/resources`: `APIGatewayV2DomainName`, `APIGatewayV2ApiMapping`, `APIGatewayV2Deployment`, `APIGatewayV2Model`, `APIGatewayV2ProductPage` and `APIGatewayV2ProductRestEndpointPage`
- Amplify: `AmplifyDomainAssociation`, `AmplifyWebhook` and `AmplifyBackendEnvironment`
- CodeArtifact: `CodeArtifactRepository` and `CodeArtifactPackageGroup`
- CodeCommit: `CodeCommitBranch`
- CodeConnections: `CodeConnectionsSyncConfiguration`
- CodePipeline: `CodePipelineCustomActionType`
- CodeStar Notifications: `CodestarNotificationsNotificationRule`
- EventBridge Schemas: `SchemasRegistry`, `SchemasSchema` and `SchemasDiscoverer`

All services except API Gateway are optional. Install the package of the service, such as `@notation/blueprints-aws-amplify`, and import the classes from its path, such as `@notation/aws/resources/amplify`.
