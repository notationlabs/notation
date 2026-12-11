---
"@notation/cloudflare": patch
---

`KVValue` and `KVJsonValue` check that a create wrote the key from the key list, so a create no longer fails for up to a minute because Cloudflare cached a 404 for the key.

`SecretsStoreSecret` waits until a new or updated secret is active. Its `Name` must use the characters Cloudflare accepts, which are ASCII letters, digits, `-`, `_`, `[`, `\`, `]`, `^` and `` ` ``, so an app or stage name with other characters now fails validation. Its `Value` must be 1 to 65,536 bytes.

A `KVValue` or `KVJsonValue` key with a NUL, a line feed or a carriage return now fails validation, as Cloudflare refuses it in the calls that write, read and delete the key.
