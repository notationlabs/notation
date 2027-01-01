---
"@notation/aws": minor
"@notation/core": minor
"@notation/reconciler": minor
"@notation/cli": minor
---

Add optional AWS services, which you import from `@notation/aws/resources/<service>` after you install the blueprint package of the service. The main services stay in `@notation/aws/resources`. If the package is missing, the import fails with an error that says what to install.

The first optional service is CodeConnections, with the package `@notation/blueprints-aws-codeconnections`. Its resource `CodeConnectionsConnection` is **Untested**. It only follows AWS's documentation, and deploy refuses to replace it. It has no Blood version.
