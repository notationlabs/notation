---
"@notation/aws": minor
---

Add AWS Step Functions as an optional service. Install `@notation/blueprints-aws-sfn`, then import `StepFunctionsStateMachine`, `StepFunctionsActivity`, `StepFunctionsStateMachineVersion` and `StepFunctionsStateMachineAlias` from `@notation/aws/resources/sfn`. The version and the alias are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of the four has a Blood version.
