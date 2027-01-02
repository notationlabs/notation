---
"@notation/aws": minor
---

Add 11 more Amazon SageMaker AI classes to `@notation/aws/resources/sagemaker`:

- Hosting: `SageMakerEndpoint` and `SageMakerEndpointConfig`
- Studio: `SageMakerDomain`, `SageMakerSpace`, `SageMakerApp` and `SageMakerAppImageConfig`
- Notebooks: `SageMakerNotebookInstance` and `SageMakerCodeRepository`
- Features, models and review: `SageMakerFeatureGroup`, `SageMakerModelPackageGroup` and `SageMakerWorkteam`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.
