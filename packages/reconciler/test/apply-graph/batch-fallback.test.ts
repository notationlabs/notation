/**
 * Checks that the graph with batches has no loop in random states, so that
 * deploy never falls back to the chain for them. Each state has two tokens
 * that rotate, `p` and `q`, whose consumers are spread over the resources of
 * a random scenario.
 *
 * A loop of the graph with batches needs a path from the apply node of a
 * turn in a batch to the decide node of another turn in it. If the path is
 * there before the batch is made, the turns go in different batches. So the
 * path must come from a later chain, whose turns the batch nests. For that,
 * the decide node of the replaced resource Y of a "delete before" pair
 * [D, Y] must reach a turn of the batch through D, while Y's apply node
 * comes after that turn. In the sweeps for this test, every switched pair
 * had Y's apply node before D's, and no state needed the fallback.
 *
 * `BATCH_FALLBACK_STATES` sets the number of states, and
 * `BATCH_FALLBACK_SEED` the seed.
 */
import { describe, expect, it } from "vitest";
import { buildApplyGraph } from "../../src/apply-graph";
import { credentialConsumers } from "../../src/credentials";
import {
  ResourceCycleError,
  assertCycleDeletesOrdered,
  orderDeployUnits,
} from "../../src/cycles";
import type { ResourceRegistry } from "../../src/resource-registry";
import {
  defineWorld,
  type CodeResource,
  type Scenario,
} from "../helpers/fake-cloud";
import {
  TIMEOUT,
  randomScenario,
  recordsOf,
  report,
  rng,
} from "../helpers/random-scenarios";

const STATES = Number(process.env.BATCH_FALLBACK_STATES ?? 3000);
const SEED = Number(process.env.BATCH_FALLBACK_SEED ?? 7);

/** Adds the tokens to a random scenario, with consumers of each. */
function withTokens(base: Scenario, r: () => number): Scenario {
  const taken = new Map(
    base.next.map(({ id }) => {
      const draw = r();
      return [id, draw < 0.3 ? "p" : draw < 0.6 ? "q" : undefined];
    }),
  );
  const add = (code: CodeResource[]): CodeResource[] => [
    { id: "p", type: "P", deps: [] },
    { id: "q", type: "P", deps: [] },
    ...code.map((resource) => {
      const token = taken.get(resource.id);
      return token
        ? {
            ...resource,
            deps: [
              ...resource.deps,
              { id: token, key: false, credential: true },
            ],
          }
        : resource;
    }),
  ];
  return {
    ...base,
    types: { ...base.types, P: { blocks: [], producer: true } },
    old: add(base.old),
    next: add(base.next),
  };
}

describe.each([false, true])("graphs with batches, cycle: %s", (cycle) => {
  // Each half takes a few seconds, more than Vitest's default limit on a
  // slow machine.
  it("have no loop, so that deploy uses them", { timeout: TIMEOUT }, () => {
    const r = rng(SEED + (cycle ? 1 : 0));
    const counts = { built: 0, batched: 0, chain: 0 };
    for (let index = 0; index < STATES; index++) {
      const scenario = withTokens(randomScenario(r, { cycle, mutate: 0.6 }), r);
      const world = defineWorld(scenario.types);
      const resources = world.declare(scenario.next, {});
      let units;
      try {
        units = orderDeployUnits(resources);
        for (const code of [scenario.old, scenario.next]) {
          for (const unit of orderDeployUnits(world.declare(code, {}))) {
            assertCycleDeletesOrdered(unit);
          }
        }
      } catch {
        // Deploy refuses these cycles before it builds the graph.
        continue;
      }
      const stats: { graphs: number; batched?: boolean } = { graphs: 0 };
      try {
        buildApplyGraph({
          units,
          records: recordsOf(scenario, r, r() < 0.5),
          registry: world.registry as ResourceRegistry,
          credentials: credentialConsumers(resources),
          stats,
        });
      } catch (error) {
        // A loop with no pair to switch refuses the deploy.
        if (ResourceCycleError.is(error)) continue;
        throw error;
      }
      counts.built++;
      if (stats.batched === true) counts.batched++;
      if (stats.batched === false) {
        counts.chain++;
        expect.fail(`The batches made a loop: ${JSON.stringify(scenario)}`);
      }
    }
    report(`graphs with batches, cycle: ${cycle}`, counts);
    expect(counts.batched).toBeGreaterThan(0);
  });
});
