# CLI flags

The native executable accepts the command and its options in either order. Value options accept a space or `=` between the option and its value. Use `notation --help` or `notation -h` for the command list.

## Select a project and engine

| Flag | Use |
| --- | --- |
| `--config <path>` | Select `package.blood` or a TypeScript config file. See [Project lookup](./project-config.md#project-lookup). |
| `--stage <name>` | Select the deployment stage. Required when the app has no default. |
| `--live` | Use the configured state and real providers. Required for a TypeScript deployment, shared state, credential sources and installed providers. |
| `--engine blood` | Use the native reconciler, the default. |
| `--engine typescript` | Use the installed TypeScript reconciler. Requires `--live` with plan, deploy, destroy or watch. |

The engine option leaves the declaration language alone. Use `--config` when both projects are present. The native CLI has a local preview for Blood apps. The TypeScript executable has no equivalent preview mode.

## Change behaviour

| Flag | Commands | Effect |
| --- | --- | --- |
| `--no-compile` | graph, deploy with `--live` | Reuse a [previous build](../cli/compile.md) |
| `--concurrency <count>` | deploy, destroy | Positive whole number of simultaneous resource changes. Defaults to 10. |
| `--no-drift-detection` | deploy | Skip drift reads of unchanged resources |
| `--replace <id>` | plan | Preview replacing the current instance |
| `--replace <id>@<hash>` | deploy | Request replacement of the instance identified by plan |
| `--override-loss-protection <id>` | plan, deploy | Accept data loss for an explicitly requested replacement of that ID |
| `--credential <id>.<name>=<variable>` | plan with `--live` | Preview supplying a credential from the environment |
| `--credential <id>.<name>@<hash>=<variable>` | deploy with `--live` | Supply the credential for that instance |

Repeat replacement, protection and credential flags for separate targets. Use the command printed by [plan](../cli/plan.md) after reviewing it. Put the environment variable's name in the command. Its value must stay out of the command line.

Stateless drivers manage their own targets. Their deploys reject concurrency, replacement, loss protection, credential overrides and disabling drift detection.

## Output

Use one of `--json` or `--pretty` for plan, deploy, destroy or state deploy. The default is readable output on a terminal or in CI, and JSON on a pipe outside CI. `CI` is active when its value is nonempty and differs from `0` and `false`.

`notation plan --json` writes one [plan](./plan-schema.md). Deploy and destroy stream events one per line. Capture standard output separately from build diagnostics. The native process returns 0 on success, 2 for a usage error and 1 for an operation failure.

## Simulator

[The separate sim command](../cli/sim.md) accepts `--stage <name>`, `--api <id>`, `--header 'Name: value'` (or `-H`), `--claims '<json>'` and `--base64`. Select an API only with an HTTP method and path. A claims object supplies an identity for a local exercise. It does not verify a JWT signature.
