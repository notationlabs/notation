---
"@notation/cloudflare": minor
---

Add `notifications.NotificationsPolicy` to `@notation/cloudflare/resources`, which manages the events that Cloudflare reports and where it sends the message. The API token needs the Notifications Write permission.

Add five resources that are **Untested**, so deploy refuses to replace them: `observability.ObservabilityIssueAutomation`, `workersForPlatforms.DispatchNamespace`, `pipelines.PipelinesPipeline`, `pages.PagesDomain` and `images.ImagesVariant`. A Blood app declares the same pipeline with `notation.cloudflare.pipelines_pipeline`.
