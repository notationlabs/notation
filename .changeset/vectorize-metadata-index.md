---
"@notation/cloudflare": minor
---

Add `vectorize.VectorizeMetadataIndex` to `@notation/cloudflare/resources`, which creates and deletes a metadata index of a Cloudflare Vectorize index, so that queries can filter by a metadata property. Deploy waits until Cloudflare has processed the change. It fails when the property or its type changes, unless you pass `--replace` and `--override-loss-protection`.
