---
"@notation/cli": minor
"@notation/core": minor
"@notation/reconciler": minor
"@notation/resource": minor
"@notation/aws": minor
"@notation/cloudflare": minor
---

Declare apps in Blood and run either Blood or TypeScript declarations with either deployment engine. Keep existing resource IDs, SQLite records and shared state when switching. Blood users install the native CLI and simulator with `blood/install.sh`, and apps fetch the package `notation` from Git.

Lambda updates preserve unchanged credentials and keep secret values out of state. EventBridge `once` schedules require a whole UTC minute between 1970 and 2199.
