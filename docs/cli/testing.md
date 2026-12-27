# Testing locally

You can check application logic, build artifacts and resource declarations separately before deploying a stage.

## Test the handler's work

Keep the part that calculates a result in a function you can call without cloud credentials. For example, the shop sells tea at 350 pence per item.

::code-group

```ts [shared/price.ts]
export function teaPrice(quantity = 1) {
  return { item: "tea", pence: 350 * quantity };
}
```

```ts [shared/price.test.ts]
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { teaPrice } from "./price.ts";

test("two packets of tea", () => {
  assert.deepEqual(teaPrice(2), { item: "tea", pence: 700 });
});
```

::

On Node 24, run the test directly.

```sh [Terminal]
node --test shared/price.test.ts
```

A unit test can check arithmetic or input validation. To exercise bindings, run a Worker in a compatible runtime with the bindings it expects.

## Check the declarations

Use [compile](./compile.md) to check the modules and [graph](./graph.md) to inspect the resulting resources. These commands run the project code.

```sh [Terminal]
@pm.run("notation", "compile")
pnpm exec notation graph --no-compile </dev/null
```

An isolated [SQLite configuration](../core/state.md#local-database) lets you try a plan against empty state. Give it a separate path and stage. Keep that same path if you decide to deploy. A local database tracks real resources, and a normal TypeScript deploy uses the real providers.

## Compare both languages

When porting a handler, send the same input to the Blood [simulator](../../blood/docs/cli/sim.md). It runs the Blood handlers and shows the queue messages and storage operations they make. Use a separate stage for the final check of permissions and provider behaviour.
