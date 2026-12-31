---
"@notation/aws": patch
---

Bring the API Gateway resources up to date with their blueprints:

- Deploy no longer plans the same update each time for an `Api` whose CORS headers or origins have capitals, or whose CORS methods are in lower case, for a `Stage` whose log group ARN ends with `:*`, or for a `Route` whose method is in lower case.
- Removing `DisableExecuteApiEndpoint`, `AutoDeploy`, `AuthorizationType`, `ApiKeyRequired`, `TimeoutInMillis` and some other fields from config now sets them back to the values of a new resource. API Gateway kept the old values before.
- Values that API Gateway refuses now fail before deploy calls AWS, such as a route path with a trailing slash, an authorizer without an audience, an empty stage variable or a tag key that starts with `aws:`.
- `RouteAuth` takes only the `AuthorizerType` `"JWT"`, and requires `JwtConfiguration`. AWS refused every other config.
