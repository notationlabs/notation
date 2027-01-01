---
"@notation/cloudflare": minor
---

Add five resources to `@notation/cloudflare/resources`: `observability.ObservabilityIssueAutomation`, `workersForPlatforms.DispatchNamespace`, `pipelines.PipelinesPipeline`, `pages.PagesDomain` and `images.ImagesVariant`. They are **Untested**, so deploy refuses to replace them. A Blood app declares the same pipeline with `notation.cloudflare.pipelines_pipeline`.
