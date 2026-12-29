---
"@notation/cli": patch
"@notation/aws": patch
"@notation/core": patch
---

Use matching releases of the native CLI and the TypeScript packages. The Blood engine now stops if your app overrides a built-in operation or rule such as `rejectChange`. Use `--engine typescript` to keep the override. The provider graph identifies affected classes, including changes to deletion rules.

For TypeScript apps, Blood can use the app's AWS SDK credentials, including container roles, without the AWS CLI. Independent provider operations can run concurrently. Keep request-specific values out of shared variables.

For Blood projects, both engines use Blood to build single-file and Lambda ZIPs. You can remove the system `zip` dependency. Keep existing archives to avoid a new upload just because the rebuilt ZIP has a different hash.
