---
"@notation/cloudflare": patch
---

Adding an `R2PublicAccess` back seconds after deploy turned the access off no longer fails with "already has public access". For a few seconds after a change, Cloudflare can read a bucket's r2.dev access as it was, so the create now reads again every 2 seconds while the access reads as on, and turns it on at the first read that shows it off. It still fails, as before, when the access reads as on for 40 seconds.
