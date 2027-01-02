---
"@notation/aws": minor
---

Add 9 more Amazon SageMaker AI classes to `@notation/aws/resources/sagemaker`:

- Experiments: `SageMakerTrial` and `SageMakerTrialComponent`
- Processing and Studio: `SageMakerProcessingJob`, `SageMakerUserProfile` and `SageMakerStudioLifecycleConfig`
- Monitoring: `SageMakerMonitoringSchedule`, `SageMakerModelMonitorConfig`, `SageMakerModelQualityJobDefinition` and `SageMakerModelExplainabilityJobDefinition`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.
