---
"@notation/aws": minor
---

Add the REST APIs of API Gateway as an optional service. Install `@notation/blueprints-aws-api-gateway` and import from `@notation/aws/resources/api-gateway-rest`:

- `APIGatewayRestApi`, `APIGatewayResource`, `APIGatewayResourceMethod`, `APIGatewayMethodResponse`, `APIGatewayIntegration`, `APIGatewayIntegrationResponse` and `APIGatewayGatewayResponse`
- `APIGatewayDeployment` and `APIGatewayStage`. `restApiDeployment` makes another deployment each time the API changes
- `APIGatewayModel`, `APIGatewayRequestValidator` and `APIGatewayAuthorizer`
- `APIGatewayApiKey`, `APIGatewayUsagePlan` and `APIGatewayUsagePlanKey`
- `APIGatewayDomainName` and `APIGatewayBasePathMapping`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version. Headers and stage variables that hold a secret have params of their own, `SecretRequestHeaders` and `SecretVariables`, which only take credentials.
