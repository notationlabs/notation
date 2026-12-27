---
"@notation/cloudflare": minor
---

Add `artifacts.ArtifactsNamespace` to `@notation/cloudflare/resources`, which creates and deletes a Cloudflare Artifacts namespace. Cloudflare can't change a namespace, so deploy fails when its name or jurisdiction changes, unless you pass `--replace` and `--override-loss-protection`.
