---
"@notation/aws": minor
---

Add 4 optional AWS services. Install the blueprint package of a service, such as `@notation/blueprints-aws-gamelift`, and import its classes from the path of the service, such as `@notation/aws/resources/gamelift`:

- `gamelift`: `GameLiftMatchmakingRuleSet`, `GameLiftMatchmakingConfiguration`, `GameLiftGameServerGroup`, `GameLiftLocation` and `GameLiftVpcPeeringAuthorization`
- `transfer`: `TransferFamilyProfile`, `TransferFamilyAgreement` and `TransferFamilyWorkflow`
- `pinpoint-sms-voice-v2`: `EndUserMessagingOptOutList`, `EndUserMessagingPool`, `EndUserMessagingProtectConfiguration`, `EndUserMessagingRcsAgent` and `EndUserMessagingRegistration`
- `imagebuilder`: `ImageBuilderComponent`, `ImageBuilderImageRecipe`, `ImageBuilderContainerRecipe`, `ImageBuilderInfrastructureConfiguration`, `ImageBuilderImagePipeline` and `ImageBuilderWorkflow`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.
