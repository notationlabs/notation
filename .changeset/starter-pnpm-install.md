---
"create-notation": patch
---

With pnpm 11 and later, `create-notation` finishes without an error. It used to stop with `ERR_PNPM_IGNORED_BUILDS`, because pnpm needs a decision about esbuild's install script. The project now has a `pnpm-workspace.yaml` that tells pnpm not to run the script, which Notation doesn't need. Inside an existing pnpm workspace, `create-notation` doesn't add this file. If the install fails there, it names the file to change.

When an install fails with any package manager, `create-notation` prints the command that finishes it, not a stack trace, and exits with code 1.
