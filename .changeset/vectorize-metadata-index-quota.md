---
"@notation/cloudflare": patch
---

Fix a `VectorizeMetadataIndex` deploy that failed with `max number of metadata indexes reached` when Cloudflare had already created the metadata index as the tenth of its index, but didn't list it yet. The messages for a metadata index that already exists, and for an index that is full, now say to wait until Cloudflare no longer lists the deleted one.
