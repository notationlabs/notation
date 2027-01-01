---
"@notation/aws": minor
---

Add Amazon Cognito user pools as an optional service. Install `@notation/blueprints-aws-cognito-identity-provider` and import `CognitoUserPool`, `CognitoUserPoolClient`, `CognitoGroup`, `CognitoResourceServer`, `CognitoIdentityProvider` and `CognitoUserPoolDomain` from `@notation/aws/resources/cognito-identity-provider`. Deploy refuses changes that would lose the users of a pool, and keeps the settings that your code doesn't set. It can't turn on authenticator apps, codes by email or passkeys. `CognitoIdentityProvider` and `CognitoUserPoolDomain` are **Untested**, and deploy refuses to replace them. The resources have no Blood version.
