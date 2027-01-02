---
"@notation/aws": minor
---

Add Amazon SageMaker AI as an optional service. Install `@notation/blueprints-aws-sagemaker` and import its 14 classes from `@notation/aws/resources/sagemaker`:

- Lineage and experiments: `SageMakerAction`, `SageMakerContext` and `SageMakerExperiment`
- Training and images: `SageMakerHyperParameterTuningJob`, `SageMakerImage`, `SageMakerHub` and `SageMakerAiWorkloadConfig`
- Review and monitoring: `SageMakerHumanTaskUi`, `SageMakerFlowDefinition`, `SageMakerDataQualityJobDefinition` and `SageMakerModelBiasJobDefinition`
- Inference and tracking: `SageMakerInferenceExperiment`, `SageMakerInferenceRouter` and `SageMakerMlflowTrackingServer`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.
