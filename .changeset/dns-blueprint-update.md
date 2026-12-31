---
"@notation/cloudflare": patch
---

Bring `DNSRecord` up to date with its blueprint:

- Deploy no longer updates an `HTTPS` or `SVCB` record each time when its `value` has a port with leading zeros, or a numbered key with a space, a semicolon or a character outside ASCII. The same goes for a `CERT` record whose certificate has tabs or line breaks.
- Values that Cloudflare refuses now fail before deploy calls Cloudflare, such as a quoted `TXT` record with an open quote, a digest that isn't hexadecimal, a certificate that isn't Base64, or a service parameter with a key in upper case.
