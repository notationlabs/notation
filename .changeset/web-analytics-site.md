---
"@notation/cloudflare": minor
---

Add `webAnalytics.WebAnalyticsSite` to `@notation/cloudflare/resources`, which manages a website in Cloudflare Web Analytics. Set `Host` for a website that Cloudflare doesn't proxy, or `ZoneTag` for one that it does. The output `Snippet` is the HTML that measures a page. Deploy never takes over the existing site of a zone, and it refuses to replace a site, because that would delete its token and analytics. The API token needs the Account Settings Write permission.
