---
"@notation/cloudflare": minor
---

Add `turnstile.TurnstileWidget` to `@notation/cloudflare/resources`, which manages a Cloudflare Turnstile widget. Deploy changes a widget in place and outputs its `Sitekey`. It refuses to replace a widget, because that would delete the sitekey and secret. The secret isn't an output, so copy it from the Cloudflare dashboard. The API token needs the Turnstile Sites Write permission.
