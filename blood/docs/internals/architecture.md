# Architecture

A deployment has two independent choices. The front end evaluates the app in the language it was written in. The engine reads state, decides what to change and calls providers. This separation lets a team test a new engine on the old declarations before changing a handler.

## Follow one request

In `blood/packages/cli/main.blood`, `start` selects the project and build mode. For a native plan or deploy, `once` chooses the store, `run` prepares any provider classes, and `run_with_credentials` opens the credential session. The command then calls the planner or the engine.

| Service | Responsibility | Implementations to start with |
| --- | --- | --- |
| `FrontEnd` | Evaluate declarations, build code and resolve parameters with known outputs | `front_end.blood` |
| `Cloud` | Describe types and carry out provider operations | `cloud.blood`, `providers.blood` |
| `State` | Store records and hold the deployment lease | `sqlite.blood`, `shared_state.blood`, `state.blood` |
| `Credentials` | Hold a credential version for one run and load a value for a write | `credentials.blood` |
| `Progress` | Report decisions, operations and failures | `progress.blood` |

Providers live under `blood/packages/notation`. The SDK declares what the app wants. Code in each provider's `resources/` directory works with resolved instances.

## Cross the language boundary

A TypeScript front end keeps a [graph server](./protocol.md) open. The native engine can ask it to evaluate a mapped output when an upstream resource finishes. A Blood front end can instead feed its manifest to the TypeScript engine. That path reconstructs the config, contributions and named dependencies that the TypeScript classes expect.

These paths share a [state contract](./state-store.md). They do not need to agree on the implementation of a scheduler. They must agree on a resource's type, ID, key, recorded configuration, parameter values and outputs.

## Check a change

Use a fresh stage or a copy of a local fixture. Plan the same declarations with each engine. Apply with one and check that a live plan with the other sees no unexpected work. Then change one mutable field and repeat in reverse. This catches differences in normalization that comparing two empty-stage plans misses.
