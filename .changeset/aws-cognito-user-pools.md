---
"@notation/aws": minor
---

Add Amazon Cognito user pools as an optional service. Install `@notation/blueprints-aws-cognito-identity-provider` and import `CognitoUserPool`, `CognitoUserPoolClient`, `CognitoGroup`, `CognitoResourceServer`, `CognitoIdentityProvider` and `CognitoUserPoolDomain` from `@notation/aws/resources/cognito-identity-provider`. Deploy refuses changes that would lose the users of a pool, and keeps the settings that your code doesn't set. If your code sets only some members of an object, such as `LambdaConfig`, a change to that object removes the others. It can't turn on authenticator apps, codes by email or passkeys. Deploy refuses to replace `CognitoIdentityProvider` and `CognitoUserPoolDomain`, because users couldn't sign in until the new one exists. A domain of your own and identity providers other than Google are untested. The resources have no Blood version.
