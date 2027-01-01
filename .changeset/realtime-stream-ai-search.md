---
"@notation/cloudflare": minor
---

Add six classes to `@notation/cloudflare/resources`:

- `realtime.RealtimeSfuApp` manages a Cloudflare Realtime SFU app. Notation doesn't output its secret. The API token needs the Realtime permission.
- `aiSearch.AiSearchNamespace` manages an AI Search namespace and its public endpoint. It never takes over an existing namespace. The API token needs the AI Search Write permission.
- `aiSearch.AiSearchToken`, `stream.StreamLiveInput`, `stream.StreamWatermark` and `moq.MoqRelay` are **Untested**. They only follow Cloudflare's documentation, and deploy never replaces them.

A Blood app can declare four of them, with `realtime_sfu_app`, `ai_search_token`, `stream_watermark` and `moq_relay` of `notation.cloudflare`.
