---
"@notation/cli": patch
"@notation/aws": patch
"@notation/core": patch
---

Use matching releases of the native CLI and the TypeScript packages. The Blood engine now stops if your app overrides a built-in operation or rule such as `rejectChange`. Use `--engine typescript` to keep the override. If you remove a declaration that used a different provider package for a built-in type, use the TypeScript engine with that package installed for cleanup.

For TypeScript apps, Blood can use the app's AWS SDK credentials, including container roles, without the AWS CLI. Independent provider operations can run concurrently. Keep request-specific values out of shared variables. The CLI can resolve a workspace root installation. It passes the state token to Blood over a pipe. It refuses to print the token to a terminal.

For Blood projects, both engines use Blood to build single-file and Lambda ZIPs. You can remove the system `zip` dependency. Keep existing archives to avoid a new upload just because the rebuilt ZIP has a different hash.
