---
"@notation/cloudflare": minor
---

Add `flagship.FlagshipFlag` to `@notation/cloudflare/resources`, which manages a feature flag of a Cloudflare Flagship app, with its variations and targeting rules. Deploy changes a flag in place, and sets back a flag that was changed outside notation. A new `Key` creates the new flag before it deletes the old one. Create fails when the app already has a flag with the key.
