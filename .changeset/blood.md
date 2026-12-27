---
"@notation/blood": minor
"@notation/cli": minor
"@notation/core": minor
"@notation/reconciler": minor
"@notation/resource": minor
"@notation/aws": minor
"@notation/cloudflare": minor
---

Declare apps in Blood and run either Blood or TypeScript declarations with either deployment engine. Keep existing resource IDs, SQLite records and shared state when switching. The Blood SDK includes a CLI, a simulator and build tools for Lambda and Workers.

Lambda updates preserve unchanged credentials and keep secret values out of state. EventBridge `once` schedules require a whole UTC minute between 1970 and 2199.
