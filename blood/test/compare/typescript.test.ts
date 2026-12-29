import assert from "node:assert/strict";
import { test } from "vitest";
import { rng } from "../../../packages/reconciler/test/helpers/random-scenarios";
import { Orders, type Engine } from "../helpers/orders";
import type { PlanNode } from "../helpers/project";

type Rate = {
  name: string;
  price: number;
  edition: number;
  deps: string[];
  note?: string;
};

function history(seed: number) {
  const random = rng(seed);
  const int = (max: number) => Math.floor(random() * max);
  // Keep independent calls in every batch, even in the smallest graph.
  const roots = 3 + int(4);
  const size = roots + 3 + int(5);
  const rates: Rate[] = [];
  function add(i: number) {
    const deps =
      i < roots ? [] : rates.filter(() => int(3) === 0).map((r) => r.name);
    if (i >= roots && !deps.length) deps.push(rates[int(roots)]!.name);
    rates.push({
      name: "r" + i,
      price: int(100),
      edition: 0,
      deps,
      note: int(2) ? "sale" : undefined,
    });
  }
  for (let i = 0; i < size; i++) add(i);
  const steps = [structuredClone(rates)];
  for (let i = 0; i < 2; i++) {
    rates.pop();
    for (const [index, rate] of rates.entries()) {
      if (index >= 3 && int(3) === 0) continue;
      if (!int(2)) rate.price++;
      rate.note = rate.note ? undefined : "sale";
    }
    if (int(2)) rates[int(roots)]!.edition++;
    rates[roots]!.deps = [rates[int(roots)]!.name];
    add(size + i);
    steps.push(structuredClone(rates));
  }
  return steps;
}

function source(app: Rate[]) {
  return `
import { Rate } from "@acme/billing/resources";
import { kv } from "@notation/cloudflare/resources";
import { setTimeout } from "node:timers/promises";

class Offer extends Rate.requireDependencies().deriveParams(async ({ deps, config }) => {
  await setTimeout(config.price % 4);
  return {
    links: Object.values(deps).map(({output}) =>
      [output.id, output.summary.price, Object.hasOwn(output.summary, "missing")].join("/")
    ),
    detail: {
      list: [undefined, null, config.price],
      missing: undefined,
      literal: { $type: "undefined" },
      ...(config.note ? { offer: { $type: "object", value: [undefined, false, 0] } } : {}),
    },
  };
}) {
  get rateId() {
    return this.outputRef("id");
  }
}

const offers = new Map<string, Offer>();
for (const { name, price, note, deps, edition } of ${JSON.stringify(app)}) {
  offers.set(name, new Offer(name, {
    config: { name: name + "-" + edition, price, note },
    dependencies: Object.fromEntries(deps.map(id => [id, offers.get(id)])),
  }));
}

const namespace = new kv.KVNamespace("catalog", {
  config: { Title: "catalog", Jurisdiction: undefined },
});
new kv.KVJsonValue("prices", {
  config: {
    Key: "offers",
    Value: Object.fromEntries([...offers].map(([name, rate]) => [name, rate.rateId])),
  },
  dependencies: { namespace },
});
`;
}

const sort = (nodes: PlanNode[]) =>
  nodes.sort((a, b) => a.id.localeCompare(b.id));

function resetRequests(orders: Orders) {
  orders.project.cloud.resetRequests();
  orders.billing.reset();
}

function checkReads(orders: Orders) {
  assert.ok(orders.billing.requests.every((r) => r.startsWith("GET ")));
  assert.deepEqual(orders.project.cloud.writes, []);
}

async function plans(orders: Orders, quiet: boolean) {
  resetRequests(orders);
  const ts = sort(await orders.plan("typescript"));
  checkReads(orders);
  resetRequests(orders);
  const blood = sort(await orders.plan("blood"));
  assert.deepEqual(blood, ts);
  checkReads(orders);
  if (quiet) {
    assert.deepEqual(
      ts.filter((n) => n.decision !== "noop"),
      [],
    );
    assert.ok(
      orders.billing.peak > 1,
      "Blood should ask for several reads at once",
    );
  }
}

const rateId = (name: string) => `@acme/billing:rate:${name}`;

function check(orders: Orders, app: Rate[]) {
  const records = orders.project.records();
  const live = [...orders.billing.items.values()];
  assert.equal(live.length, app.length);
  assert.equal(records.length, app.length + 2);
  const namespaces = orders.project.cloud.namespaces;
  assert.equal(namespaces.size, 1);
  const [catalog] = namespaces.values();
  const byName = new Map(
    app.map(({ name, edition }) => [
      name,
      live.find((item) => item.name === `${name}-${edition}`)!,
    ]),
  );
  const prices = Object.fromEntries(
    [...byName].map(([name, { id }]) => [name, id]),
  );
  assert.deepEqual(JSON.parse(catalog!.keys.get("offers")!), prices);
  assert.deepEqual(
    records.find((r) => r.id === "cloudflare:kv-json:prices")!.params.Value,
    prices,
  );
  assert.deepEqual(orders.project.cloud.unknown, []);
  for (const { name, price, note, deps, edition } of app) {
    const record = records.find((r) => r.id === rateId(name))!;
    const item = byName.get(name)!;
    const links = deps.map((dep) => {
      const parent = byName.get(dep)!;
      return [parent.id, parent.price, true].join("/");
    });
    const detail = {
      list: ["unset", null, price],
      literal: { $type: "undefined" },
      missing: "unset",
      ...(note
        ? { offer: { $type: "object", value: ["unset", false, 0] } }
        : {}),
    };
    assert.deepEqual(
      { ...item, detail: JSON.parse(String(item.detail)) },
      {
        id: record.output.id,
        name: `${name}-${edition}`,
        price,
        links,
        note: note ?? null,
        detail,
      },
    );
    const config = {
      name: item.name,
      price,
      note: note ?? { $type: "undefined" },
    };
    assert.partialDeepStrictEqual(record, {
      config,
      params: config,
      type: "acme/billing/Rate",
      provider: "@acme/billing/resources",
    });
    assert.equal(record.pendingDelete ?? false, false);
    assert.equal(record.pendingUpdate, undefined);
    assert.deepEqual(record.retired ?? [], []);
    assert.deepEqual(record.params.detail, {
      list: [{ $type: "undefined" }, null, price],
      literal: { $type: "object", value: { $type: "undefined" } },
      missing: { $type: "undefined" },
      ...(note
        ? {
            offer: {
              $type: "object",
              value: {
                $type: "object",
                value: [{ $type: "undefined" }, false, 0],
              },
            },
          }
        : {}),
    });
    assert.deepEqual(record.params.links, links);
    assert.deepEqual(record.dependsOn, deps.map(rateId).sort());
    assert.equal(record.needsRead ?? false, false);
    assert.deepEqual(record.output.summary, {
      price,
      missing: { $type: "undefined" },
    });
  }
}

async function run(seed: number) {
  await using orders = await Orders.create();
  // The workspace discovers Workers from runtime files as well as the entry point.
  await orders.project.remove("runtime/api.ts");
  orders.billing.delay = 12;
  let engine: Engine = seed % 2 ? "typescript" : "blood";
  for (const [index, app] of history(seed).entries()) {
    await orders.project.write("infra/main.ts", source(app));
    await plans(orders, false);
    orders.billing.reset();
    await orders.ok(engine, "deploy", "--concurrency", "6");
    assert.ok(orders.billing.peak > 1);
    check(orders, app);
    await plans(orders, true);
    engine = engine === "blood" ? "typescript" : "blood";
    if (index === 0) {
      resetRequests(orders);
      await orders.ok(engine, "deploy", "--concurrency", "6");
      checkReads(orders);
      check(orders, app);
    }
  }
  await orders.ok(engine, "destroy");
  assert.deepEqual(orders.project.records(), []);
  assert.equal(orders.billing.items.size, 0);
  assert.deepEqual(orders.project.cloud.inventory(), []);
}

const start = Number(process.env.TS_COMPARE_SEED ?? 0);
const count = Number(
  process.env.TS_COMPARE_COUNT ?? (process.env.TS_COMPARE_SEED ? 1 : 3),
);
if (
  !Number.isSafeInteger(start) ||
  start < 0 ||
  !Number.isSafeInteger(count) ||
  count < 1 ||
  start + count > 2 ** 32
) {
  throw new Error(
    "Choose a positive TS_COMPARE_COUNT and a TS_COMPARE_SEED range within 0–4294967295",
  );
}

test.concurrent.each(Array.from({ length: count }, (_, i) => start + i))(
  "both engines deploy a generated TypeScript app, seed %i",
  async (seed) => {
    try {
      await run(seed);
    } catch (cause) {
      throw new Error(`TS_COMPARE_SEED=${seed} pnpm exec pok test compare`, {
        cause,
      });
    }
  },
);
