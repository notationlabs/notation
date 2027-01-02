import { test, inject } from "vitest";
import { Blood } from "./blood";
import { generate, rewrite, type Item, type Step } from "./cases";
import { run, type Engine } from "./run";

function* reductions(steps: Step[]) {
  // Drop whole runs of steps, including pairs of engine switches.
  for (
    let size = Math.ceil(steps.length / 2);
    size > 1;
    size = Math.floor(size / 2)
  ) {
    for (let i = 0; i + size <= steps.length; i++) {
      yield steps.toSpliced(i, size);
    }
  }
  for (let i = steps.length - 1; i >= 0; i--) {
    yield steps.toSpliced(i, 1);
    const { app, fault, at, retryWithOther, retryApp, parallel, ...rest } =
      steps[i]!;
    if (fault) yield steps.with(i, { app, ...rest });
    for (let earlier = 1; earlier < (at ?? 1); earlier++) {
      yield steps.with(i, { ...steps[i]!, at: earlier });
    }
    if (steps[i]!.parallelReads) {
      yield steps.with(i, { ...steps[i]!, parallelReads: undefined });
    }
    if (parallel) yield steps.with(i, { ...steps[i]!, parallel: undefined });
    if (retryApp) yield steps.with(i, { ...steps[i]!, retryApp: undefined });
    if (rest.switch) yield steps.with(i, { ...steps[i]!, switch: false });
    if (rest.legacy) yield steps.with(i, { ...steps[i]!, legacy: false });
    if (retryWithOther) {
      yield steps.with(i, { ...steps[i]!, retryWithOther: false });
    }
  }
  const mapApps = (reduce: (items: Item[]) => Item[]) =>
    steps.map((s) => ({
      ...s,
      app: reduce(s.app),
      retryApp: s.retryApp && reduce(s.retryApp),
    }));
  const all = steps.flatMap((s) => [...s.app, ...(s.retryApp ?? [])]);
  for (const id of new Set(all.map((r) => r.id))) {
    yield mapApps((app) => rewrite(app, id));
    const targets = all
      .filter((r) => r.id === id)
      .flatMap((r) => r.deps.map((d) => d.id));
    for (const target of new Set(targets)) {
      yield mapApps((app) =>
        app.map((r) =>
          r.id === id
            ? { ...r, deps: r.deps.filter((d) => d.id !== target) }
            : r,
        ),
      );
    }
  }
}

async function shrink(
  blood: Blood,
  first: Engine,
  steps: Step[],
  signature: string,
): Promise<Step[]> {
  // Restart after each successful reduction. Removing an edge can make a
  // previously essential step redundant.
  for (const candidate of reductions(steps)) {
    const failure = await run(blood, candidate, first);
    if (failure?.signature === signature) {
      return shrink(blood, first, candidate, signature);
    }
  }
  return steps;
}

const start = Number(process.env.COMPARE_SEED ?? 0);
const count = Number(
  process.env.COMPARE_COUNT ?? (process.env.COMPARE_SEED ? 1 : 24),
);
if (
  !Number.isSafeInteger(start) ||
  start < 0 ||
  !Number.isSafeInteger(count) ||
  count < 1 ||
  start + count > 2 ** 32
) {
  throw new Error(
    "Choose a positive COMPARE_COUNT and a COMPARE_SEED range within 0–4294967295",
  );
}

const regressions =
  process.env.COMPARE_SEED || process.env.COMPARE_COUNT ? [] : [148, 233, 517];

function* seeds() {
  for (let seed = start; seed < start + count; seed++) yield seed;
  yield* regressions;
}

test(
  "either engine can finish a generated deployment",
  async () => {
    const blood = new Blood(inject("compare"));
    let total = 0;
    let retries = 0;
    let edited = 0;
    let concurrent = 0;
    let parallelPlans = 0;
    let lookups = 0;
    let lostDeletes = 0;
    let repeated = 0;
    try {
      for (const seed of seeds()) {
        const steps = generate(seed);
        for (const first of ["blood", "typescript"] as const) {
          const failure = await run(blood, steps, first, seed);
          if (failure) {
            const replay = `COMPARE_SEED=${seed} pnpm exec pok test compare`;
            console.error(
              `${replay} failed starting with ${first}. Shrinking…`,
            );
            const prefix = steps.slice(0, failure.index + 1);
            const small = await shrink(blood, first, prefix, failure.signature);
            const result = await run(blood, small, first);
            const history = small.map((s) => JSON.stringify(s)).join("\n");
            throw new Error(
              `${replay} started with ${first}, ${failure.phase}\n${history}`,
              { cause: result?.error ?? failure.error },
            );
          }
          total += steps.length;
          for (const step of steps) {
            if (step.parallel) concurrent++;
            if (step.parallelReads) parallelPlans++;
            if (step.retryApp) edited++;
            if (step.fault === "lost" && step.app[0]?.type === "found") {
              lookups++;
            } else if (step.fault === "lost delete") {
              lostDeletes++;
              retries++;
            } else if (step.fault) {
              retries++;
            }
            if (
              step.fault &&
              step.app[0]?.type === "opaque" &&
              !step.retryApp
            ) {
              repeated++;
            }
          }
        }
      }
      const range = [`${start}–${start + count - 1}`, ...regressions].join(
        ", ",
      );
      console.log(
        `Seeds ${range}, ${total} steps, ${total + retries} deploy attempts, ${edited} edited retries, ${concurrent} concurrent write batches, ${parallelPlans} concurrent read batches, ${lookups} in-deploy lookups, ${lostDeletes} lost delete replies, ${repeated} repeated opaque creates`,
      );
    } finally {
      blood.stop();
    }
  },
  Math.max(60_000, count * 15_000),
);
