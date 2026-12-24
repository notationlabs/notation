---
"@notation/cloudflare": minor
---

Add `workersRouting.WorkersRoute` to `@notation/cloudflare/resources`, which sends the requests for a URL pattern of a zone to a Worker. Deploy fails when the zone already has a route with the pattern.
