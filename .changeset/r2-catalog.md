---
"@notation/cloudflare": minor
---

Add `r2.R2Catalog` to `@notation/cloudflare/resources`, which turns on Basin Catalog, an Apache Iceberg REST catalog, for an R2 bucket. It can store the API token with which Cloudflare maintains the catalog's tables. Deploy fails when the bucket already has a catalog that notation didn't enable, and never deletes a catalog that has namespaces or tables. The API token of the deploy needs the Workers R2 Data Catalog Write permission.
