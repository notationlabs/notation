---
"@notation/cloudflare": minor
---

Add `artifacts.ArtifactsRepository` to `@notation/cloudflare/resources`, which creates and deletes a Git repository in a Cloudflare Artifacts namespace. Cloudflare can't change a repository, so deploy fails when its config changes, unless you pass `--replace` and `--override-loss-protection`. When a namespace is replaced, each of its repositories needs both flags too.
