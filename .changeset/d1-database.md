---
"@notation/cloudflare": minor
---

Add `d1.D1Database` to `@notation/cloudflare/resources`, which creates a Cloudflare D1 database and manages its read replication. Deploy fails when the account already has a database with the name, and refuses a change of name or jurisdiction, because it would delete the database's data. The API token needs the D1 Edit permission.
