---
"@notation/dashboard": patch
---

The dashboard is now built and tested against glob 14.0.9 and minimatch 11.0.12, which fix advisories in how glob applies `ignore` patterns and how minimatch escapes and compiles patterns. Both come in through `@fastify/static`.
