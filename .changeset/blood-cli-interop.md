---
"@notation/cli": patch
---

Use matching releases of the native CLI and `@notation/cli`. For a TypeScript configuration, the CLI now passes the store address and token to Blood over a pipe and refuses to print the token to a terminal. Installed stateless drivers can use credentials that Blood manages.

The TypeScript engine now asks Blood to build single-file ZIPs and Lambda archives for Blood projects. You can remove the system `zip` dependency. The CLI reports missing Worker entry points and mismatched bundle IDs before deployment.
