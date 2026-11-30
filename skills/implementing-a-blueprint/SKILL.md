---
name: implementing-a-blueprint
description: Generate notation resources from a blueprint with @notation/codegen. Use when asked to implement a blueprint as one or more resources.
---

The blueprints live in the blueprints repo, at `blueprints/<provider>/<area>/<name>.json`. A blueprint holds the facts about the provider: field types, allowed values, presence, which call creates, changes and reads each field, and errors. A mapping holds notation's choices only. The generator reads both and writes the resource. `packages/cloudflare/src/resources/r2/*.mapping.ts` are worked examples.

1. Create a git worktree from the `main` branch of the notation repository. Do the work there.
2. Decide which resources the blueprint maps to. Every field of the blueprint must be owned by exactly one resource, or be excluded with a reason. A resource per entry of a list has a `root` that ends in `[]`, such as `lifecycle.rules[]`. A resource that exists while a field has a value uses `exists`.
3. Write one `<resource>.mapping.ts` per resource in the provider package's `src/resources/<area>/`. The `ResourceMapping` type in `packages/codegen/src/mapping.ts` documents each option. Decide an action for every error of every operation's call.
4. If the provider package has no `codegen.config.ts`, write one. See `packages/cloudflare/codegen.config.ts`. Add tests for the generated resources to its `tests` list.
5. Run the generator from the repo root:

   ```sh
   node packages/codegen/src/cli.ts packages/<provider> <blueprints repo>
   ```

   It writes a `generated` directory next to the mappings, with a `<blueprint>.coverage.md` report, then typechecks the package and runs the tests in `tests`. It prints `done`, or prints `task: ...` and exits with 2. Do the task and run it again until it prints `done`. Do not edit files in `generated`. Change the mapping, or the runtime in `src/api/operation.ts`, instead.
6. Whenever you need a behaviour that the blueprint marks `unknown` or `assumed`, or doesn't hold, it is a gap in the blueprint. Start a subagent for each gap, following `skills/proving-a-behaviour/SKILL.md` in the blueprints repo. Record each result in the blueprint, then run the generator again.
7. Export the generated resources from the area's `index.ts`, in place of any hand-written resource they replace.
8. Run the resources against the provider: create, read, update and delete. Write an e2e test next to the existing ones, such as `test/resources/r2-bucket.e2e.test.ts`, and run it with `pok test:e2e`.
9. Report each fact you needed that the blueprint lacked, and each behaviour in the blueprint that the mapping or the generator couldn't express. Read the coverage report for fields that are excluded or not checked by the schema.
