---
"@notation/1password": patch
---

When a host guards provider changes, check before creating a credential with `op`. An ordinary stateless deploy still takes no lock.
