---
"@notation/cloudflare": minor
---

Add `d1.D1DatabaseTags` to `@notation/cloudflare/resources`, which sets the tags of a Cloudflare D1 database. Deploy fails when the database already has tags that notation didn't set. The API token needs the Tag Write permission.
