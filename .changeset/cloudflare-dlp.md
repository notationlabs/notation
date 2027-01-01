---
"@notation/cloudflare": minor
---

Add the namespace `dlp` to `@notation/cloudflare/resources`, for Cloudflare Data Loss Prevention. It has `DLPCustomPromptTopic`, `DLPDataClass`, `DLPDataTag`, `DLPEmailRule`, `DLPProximityWordValidator`, `DLPSensitivityLevel` and `DLPWorkerValidator`. They are untested, so deploy refuses to replace them. A Blood app can declare all of them except `DLPWorkerValidator`. The API token needs the Zero Trust Write permission.
