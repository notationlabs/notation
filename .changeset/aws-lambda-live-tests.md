---
"@notation/aws": minor
---

Mark `LambdaAlias`, `LambdaFunctionUrl`, `LambdaFunctionEventInvokeConfig`, `LambdaCodeSigningConfig`, `LambdaLayerVersionPermission` and `LambdaResourcePolicy` as tested, because their live tests now pass. The Lambda page says what the tests cover.

- Deploy can now create a `LambdaFunctionEventInvokeConfig` that sets nothing, and remove its last setting. Lambda refuses a request without any setting, so deploy sends the defaults.
- Deploy refuses to replace any of them except `LambdaCodeSigningConfig`, because that would cut off callers, lose events or take access away. The error says what to do instead.
- The page said that Lambda refuses a resource policy that gives access to everyone. Lambda accepts it.
