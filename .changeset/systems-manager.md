---
"@notation/aws": minor
---

Add AWS Systems Manager as an optional service. Install `@notation/blueprints-aws-ssm`, then import `SystemsManagerParameter`, `SystemsManagerMaintenanceWindow` and `SystemsManagerPatchBaseline` from `@notation/aws/resources/ssm`. The maintenance window and the patch baseline are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of the three has a Blood version.
