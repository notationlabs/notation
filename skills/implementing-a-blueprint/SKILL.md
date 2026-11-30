---
name: implementing-a-blueprint
description: Generate notation resources from a blueprint with @notation/codegen. Use when asked to implement a blueprint as one or more resources.
---

The blueprints live in the blueprints repo. A blueprint holds the facts about the provider. A `*.mapping.ts` file holds notation's choices only. `packages/cloudflare/src/resources/r2/*.mapping.ts` are worked examples.

1. Create a git worktree from the `main` branch of the notation repository. Do the work there.
2. Write the mappings, then run `node packages/codegen/src/cli.ts packages/<provider> <blueprints repo>`. Do each `task:` it prints and run it again until it prints `done`. Do not edit files in `generated`.
3. Whenever you need a behaviour that the blueprint marks `unknown` or `assumed`, or doesn't hold, it is a gap in the blueprint. Start a subagent for each gap, following `skills/proving-a-behaviour/SKILL.md` in the blueprints repo. Record each result in the blueprint, then run the generator again.
4. Run the resources against the provider: create, read, update and delete.
5. Report each fact you needed that the blueprint lacked, and each behaviour in the blueprint that the mapping or the generator couldn't express.
