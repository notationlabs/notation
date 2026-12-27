---
"@notation/cloudflare": minor
---

Add `workflows.WorkflowsScriptTriggers` to `@notation/cloudflare/resources`, which sets the event triggers of a Worker. A trigger names an event, such as a push to an Artifacts repository, and the workflows that it starts. Deploy fails when the Worker already has triggers that notation didn't set.
