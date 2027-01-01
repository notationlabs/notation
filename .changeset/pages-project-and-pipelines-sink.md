---
"@notation/cloudflare": minor
---

Add `pages.PagesProject` to `@notation/cloudflare/resources`, which manages a Cloudflare Pages project with its build settings, variables, secrets and bindings. Deploy changes them in place and keeps settings that the config doesn't have. It never takes over an existing project, and it refuses to replace one, because that would delete its deployments. The API token needs the Pages Write permission.

Also add `pipelines.PipelinesSink`, which writes the events of a pipeline to files in an R2 bucket or to an Iceberg table. It is Untested, so Notation refuses to replace a sink.
