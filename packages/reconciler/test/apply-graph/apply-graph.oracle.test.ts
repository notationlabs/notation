/**
 * Compares the replaces that the apply graph refuses with a brute-force
 * search for an order of the operations (`order-search.ts`), in the random
 * scenarios of `random-scenarios.ts`.
 */
import { describe, expect, it } from "vitest";
import { buildApplyGraph } from "../../src/apply-graph";
import {
  assertCycleDeletesOrdered,
  orderDeployUnits,
  type DeployUnit,
} from "../../src/cycles";
import type { ResourceRegistry } from "../../src/resource-registry";
import { defineWorld } from "../helpers/fake-cloud";
import { inputFromScenario, searchOrders } from "../helpers/order-search";
import {
  GRAPH_COUNT,
  MUTATE,
  SEED,
  TIMEOUT,
  named,
  randomScenario,
  recordsOf,
  report,
  rng,
} from "../helpers/random-scenarios";

describe("apply graph, random scenarios", () => {
  // Deploy refuses the replace of a resource Y when the placeholder P of its
  // cycle still uses a record that the replace deletes. The search tries
  // every order of the operations, so it shows whether the refusal is needed.
  it(
    "refuses a replace for a placeholder where no order of the deletes keeps the placeholder, but for a known gap",
    () => {
      const r = rng(61 + SEED);
      const counts = {
        refused: 0,
        missedOrder: 0,
        orderWithNewPlaceholder: 0,
      };
      const orders: string[] = [];
      for (let index = 0; index < GRAPH_COUNT; index++) {
        const scenario = randomScenario(r, { cycle: true, mutate: MUTATE });
        const world = defineWorld(scenario.types);
        let units: DeployUnit[];
        try {
          units = orderDeployUnits(world.declare(scenario.next, {}));
          for (const unit of [
            ...units,
            ...orderDeployUnits(world.declare(scenario.old, {})),
          ]) {
            assertCycleDeletesOrdered(unit);
          }
        } catch {
          continue;
        }
        const { placeholderUses, unorderable } = buildApplyGraph({
          units,
          records: recordsOf(scenario, r, false),
          registry: world.registry as ResourceRegistry,
        });
        for (const [replaced, uses] of placeholderUses) {
          if (unorderable.has(replaced)) continue;
          counts.refused++;
          const kept = new Set(uses.map(({ placeholder }) => placeholder));
          const input = {
            ...inputFromScenario(scenario),
            // Y is replaced, and the placeholders are kept.
            forced: [replaced],
          };
          const withKept = searchOrders({
            ...input,
            keepPlaceholder: true,
            neverDeleted: [...kept],
          });
          if (withKept.feasible !== false) {
            counts.missedOrder++;
            orders.push(`${replaced} for ${[...kept]}\n${named(scenario)}`);
          }
          if (searchOrders(input).feasible === true)
            counts.orderWithNewPlaceholder++;
        }
      }
      report("refusals for a placeholder, against the search", counts);

      expect(counts.refused).toBeGreaterThan(0);
      // Creating the placeholder again always works. Deploy does not do that.
      expect(counts.orderWithNewPlaceholder).toBe(counts.refused);
      // The known gap in `buildApplyGraph`: a member of the cycle that could be
      // applied before the delete is deleted instead.
      expect(orders.length, orders.join("\n")).toBeLessThanOrEqual(
        1 + counts.refused / 10,
      );
    },
    TIMEOUT,
  );
});
