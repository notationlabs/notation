---
"@notation/reconciler": minor
---

Deploy warns when it creates a resource again over an earlier create that did not finish and that it can't look up: a class with no `find` whose key the provider assigns, or which has no `read`. The earlier create may have made a resource that no record owns, and the warning, `reconciler.create.repeated`, says to find it at the provider and delete it by hand. Of the shipped classes, `LambdaIntegration` and `AccountToken` are such classes. Before, deploy created again without a word.
