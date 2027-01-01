---
"@notation/cloudflare": minor
---

Add `dataLocalization.DataLocalizationPrefixBinding` to `@notation/cloudflare/resources`. It limits the traffic of your own IP addresses to the data centers of a region. It is untested, so deploy refuses to replace it. A Blood app declares the same resource with `notation.cloudflare.data_localization_prefix_binding`. The API token needs the DLS: Write and IP Prefixes: Write permissions.
