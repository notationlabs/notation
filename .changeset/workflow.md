---
"@notation/cloudflare": minor
---

Add `workflows.Workflow` to `@notation/cloudflare/resources`, which creates, updates and deletes a Cloudflare workflow. Deploy updates the workflow whenever it deploys a new version of the workflow's Worker. A change of its name or jurisdiction would delete its instances, so deploy refuses it unless you pass `--replace` and `--override-loss-protection`. `WorkerScript` has a new output `VersionId`, the version that serves the Worker's traffic.
