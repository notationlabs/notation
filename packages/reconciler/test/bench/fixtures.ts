/**
 * The stacks that `reconciler.bench.test.ts` measures. Each fixture deploys
 * `old`, runs its `setup`, and then deploys `next` with the paths of
 * `forced` changed, which replaces those resources.
 */
import {
  n,
  k,
  type CodeResource,
  type Dep,
  type Scenario,
  type TypeInfo,
} from "../helpers/fake-cloud";

export type Fixture = {
  name: string;
  scenario: Scenario;
  /**
   * Deploys that run between `old` and `next`, such as a deploy that fails
   * and leaves a retired instance. Each is the code, the paths, and the
   * operation that fails once.
   */
  between?: { code: CodeResource[]; failing: string }[];
  /** The deploy of `next` runs in a new process, without held credentials. */
  nextProcess?: boolean;
  /** Milliseconds that each provider call takes in the deploy of `next`. */
  latency?: number;
  /** `--concurrency` of the deploy of `next`. The default is deploy's. */
  concurrency?: number;
  /**
   * Resources that take no credential and are changed by `next`, whose
   * first completed operation the bench times.
   */
  unrelated?: string[];
  /** The replaces that deploy must refuse. Every other one must converge. */
  refuses?: string[];
};

const chainOfFour: Scenario = {
  types: {
    T1: { blocks: ["T2", "T3"] },
    T2: { blocks: [] },
    T3: { blocks: ["T1"] },
  },
  old: [
    { id: "x1", type: "T2", deps: [] },
    { id: "x3", type: "T1", deps: [n("x1")] },
    { id: "x5", type: "T3", deps: [n("x3")] },
    { id: "x6", type: "T1", deps: [n("x5")] },
  ],
  next: [
    { id: "x3", type: "T1", deps: [] },
    { id: "x6", type: "T1", deps: [] },
    { id: "x1", type: "T2", deps: [n("x6")] },
    { id: "x5", type: "T3", deps: [n("x1")] },
  ],
  forced: ["x1", "x3"],
};

/** `count` copies of a scenario, with the IDs of copy i prefixed `c<i>`. */
function copies(scenario: Scenario, count: number): Scenario {
  const copy = (code: CodeResource[], index: number) =>
    code.map((resource) => ({
      ...resource,
      id: `c${index}${resource.id}`,
      deps: resource.deps.map((dep) => ({ ...dep, id: `c${index}${dep.id}` })),
    }));
  const all = (code: CodeResource[]) =>
    Array.from({ length: count }, (_, index) => copy(code, index)).flat();
  return {
    types: scenario.types,
    old: all(scenario.old),
    next: all(scenario.next),
    forced: Array.from({ length: count }, (_, index) =>
      scenario.forced.map((id) => `c${index}${id}`),
    ).flat(),
  };
}

function join(...scenarios: Scenario[]): Scenario {
  return {
    types: Object.assign({}, ...scenarios.map(({ types }) => types)),
    old: scenarios.flatMap(({ old }) => old),
    next: scenarios.flatMap(({ next }) => next),
    forced: scenarios.flatMap(({ forced }) => forced),
  };
}

const same = (
  types: Record<string, TypeInfo>,
  code: CodeResource[],
  forced: string[] = [],
): Scenario => ({ types, old: code, next: code, forced });

const apiTypes: Record<string, TypeInfo> = {
  Fn: { blocks: [], createFirst: true },
  Api: { blocks: [], createFirst: true },
  Integration: { blocks: ["Api"] },
  Authorizer: { blocks: ["Api"] },
  Route: { blocks: ["Api", "Integration", "Authorizer"] },
  Stage: { blocks: ["Api"] },
};
const apiCode: CodeResource[] = [
  { id: "fn", type: "Fn", deps: [] },
  { id: "api", type: "Api", deps: [] },
  { id: "int1", type: "Integration", deps: [k("api"), n("fn")] },
  { id: "int2", type: "Integration", deps: [k("api"), n("fn")] },
  { id: "auth", type: "Authorizer", deps: [k("api")] },
  { id: "r1", type: "Route", deps: [k("api"), n("int1"), n("auth")] },
  { id: "r2", type: "Route", deps: [k("api"), n("int2"), n("auth")] },
  { id: "stage", type: "Stage", deps: [k("api")] },
];

// The 400 resources of the benchmark in `explore/bench.ts`: four levels of
// `blocksDeleteOf`, 20 producers that rotate, 10 of them shared in pairs,
// and 10 cycles of two workers.
const stackTypes: Record<string, TypeInfo> = {
  vpc: { blocks: [] },
  subnet: { blocks: ["vpc"] },
  secret: { blocks: [], createFirst: true, producer: true },
  db: { blocks: ["subnet"] },
  role: { blocks: [], createFirst: true },
  worker: { blocks: ["db", "role"], createFirst: true },
  route: { blocks: ["worker"] },
};
function stack400(): CodeResource[] {
  const code: CodeResource[] = [];
  const key = (id: string): Dep => ({ id, key: false, credential: true });
  for (let i = 0; i < 10; i++) {
    code.push({ id: `vpc-${i}`, type: "vpc", deps: [] });
  }
  for (let i = 0; i < 40; i++) {
    code.push({
      id: `subnet-${i}`,
      type: "subnet",
      deps: [k(`vpc-${i % 10}`)],
    });
  }
  for (let i = 0; i < 20; i++) {
    code.push({ id: `secret-${i}`, type: "secret", deps: [] });
  }
  for (let i = 0; i < 50; i++) {
    code.push({
      id: `db-${i}`,
      type: "db",
      deps: [
        k(`subnet-${i % 40}`),
        n(`subnet-${(i + 7) % 40}`),
        key(`secret-${i % 20}`),
      ],
    });
  }
  for (let i = 0; i < 40; i++) {
    code.push({
      id: `role-${i}`,
      type: "role",
      deps: [n(`vpc-${i % 10}`), n(`db-${i % 50}`)],
    });
  }
  for (let i = 0; i < 120; i++) {
    const deps = [
      n(`role-${i % 40}`),
      n(`db-${i % 50}`),
      key(`secret-${i % 20}`),
    ];
    if (i % 3 === 0 && (i % 20) % 2 === 0)
      deps.push(key(`secret-${(i % 20) + 1}`));
    if (i < 100 && i % 10 === 0) deps.push(n(`worker-${i + 1}`));
    else if (i < 100 && i % 10 === 1) deps.push(n(`worker-${i - 1}`));
    code.push({ id: `worker-${i}`, type: "worker", deps });
  }
  for (let i = 0; i < 120; i++) {
    code.push({
      id: `route-${i}`,
      type: "route",
      deps: [k(`worker-${i % 120}`)],
    });
  }
  return code;
}

// A hub that many records use and block, replaced delete-first.
const hubTypes: Record<string, TypeInfo> = {
  Hub: { blocks: [] },
  User: { blocks: ["Hub"] },
};
const hubCode = (count: number): CodeResource[] => [
  { id: "hub", type: "Hub", deps: [] },
  ...Array.from({ length: count }, (_, i) => ({
    id: `u${i}`,
    type: "User",
    deps: [n("hub")],
  })),
];

// A chain in which each record uses and blocks the one before it.
const chainTypes: Record<string, TypeInfo> = { L: { blocks: ["L"] } };
const chainCode = (length: number): CodeResource[] =>
  Array.from({ length }, (_, i) => ({
    id: `l${i}`,
    type: "L",
    deps: i === 0 ? [] : [n(`l${i - 1}`)],
  }));

// A chain of nine records of a type that blocks its own type, where only
// the last uses the first in code. Its loops are connected, and the search
// for pairs to switch builds more graphs for it than its limit.
const chainOfNine: Scenario = (() => {
  const ids = Array.from({ length: 9 }, (_, i) => `a${i}`);
  return {
    types: { A: { blocks: ["A"] } },
    old: ids.map((id, i) => ({
      id,
      type: "A",
      deps: i === 0 ? [] : [n(ids[i - 1]!)],
    })),
    next: ids.map((id) => ({
      id,
      type: "A",
      deps: id === "a8" ? [n("a0")] : [],
    })),
    forced: ["a0"],
  };
})();

// A retired instance of `d` that uses `e`, while `e` uses `d`: a loop in the
// cascade of `y` that no switch removes. The deploy in `between` fails, so
// its cleanup leaves the retired instance.
const retiredTypes: Record<string, TypeInfo> = {
  Y: { blocks: [] },
  D: { blocks: ["Y", "E"], createFirst: true },
  E: { blocks: ["D"] },
  Z: { blocks: [] },
};
const retiredLoop = {
  old: [
    { id: "y", type: "Y", deps: [] },
    { id: "e", type: "E", deps: [] },
    { id: "d", type: "D", deps: [k("e"), k("y")] },
  ],
  between: [
    { id: "y", type: "Y", deps: [] },
    { id: "d", type: "D", deps: [] },
    { id: "e", type: "E", deps: [n("d")] },
    { id: "z", type: "Z", deps: [] },
  ],
  next: [
    { id: "y", type: "Y", deps: [] },
    { id: "d", type: "D", deps: [] },
  ],
} satisfies Record<string, CodeResource[]>;

// One producer that rotates, `count` consumers of its key, an `extra`
// resource that the label change adds a link to, and five unrelated
// resources that the label change updates too.
const fanTypes: Record<string, TypeInfo> = {
  Token: { blocks: [], producer: true },
  Consumer: { blocks: [], createFirst: true },
  Free: { blocks: [] },
};
function fanOut(count: number, change: "label" | "rotate" | "mixed") {
  const key: Dep = { id: "token", key: false, credential: true };
  const consumers = Array.from({ length: count }, (_, i) => `c${i}`);
  const free = Array.from({ length: 5 }, (_, i) => `free${i}`);
  const code = (labelled: boolean): CodeResource[] => [
    { id: "token", type: "Token", deps: [] },
    { id: "extra", type: "Free", deps: [] },
    ...consumers.map((id) => ({
      id,
      type: "Consumer",
      deps: labelled ? [key, n("extra")] : [key],
    })),
    ...free.map((id) => ({
      id,
      type: "Free",
      deps: labelled ? [n("extra")] : [],
    })),
  ];
  const labelled = change !== "rotate";
  return {
    scenario: {
      types: fanTypes,
      old: code(false),
      next: code(labelled),
      forced: change === "label" ? [] : [consumers.at(-1)!],
    },
    unrelated: labelled ? free : [],
    // A replace receives the key, which a new process does not hold, so
    // the token rotates and every other consumer is refreshed.
    nextProcess: change !== "label",
  };
}

const fanOuts: Fixture[] = [1, 5, 20, 50].flatMap((count) =>
  (["label", "rotate", "mixed"] as const).flatMap((change) =>
    [1, 4, 10].map((concurrency) => ({
      name: `fan-out ${count} ${change} c${concurrency}`,
      ...fanOut(count, change),
      latency: 20,
      concurrency,
    })),
  ),
);

export const fixtures: Fixture[] = [
  { name: "small noop", scenario: same(apiTypes, apiCode) },
  {
    name: "small replace",
    scenario: same(apiTypes, apiCode, ["int1", "auth"]),
  },
  { name: "stack-400 noop", scenario: same(stackTypes, stack400()) },
  {
    name: "stack-400 change",
    scenario: same(stackTypes, stack400(), [
      "subnet-1",
      "subnet-2",
      "subnet-3",
      "subnet-4",
      "worker-5",
      "worker-15",
      "worker-25",
      "worker-50",
      "worker-105",
      "worker-115",
    ]),
  },
  { name: "hub-200 noop", scenario: same(hubTypes, hubCode(200)) },
  { name: "hub-200 replace", scenario: same(hubTypes, hubCode(200), ["hub"]) },
  { name: "chain-300 noop", scenario: same(chainTypes, chainCode(300)) },
  {
    name: "chain-300 replace",
    scenario: same(chainTypes, chainCode(300), ["l0"]),
  },
  ...[1, 9, 10, 20].map((count) => ({
    name: `swaps ${count}`,
    scenario: copies(chainOfFour, count),
  })),
  {
    name: "chain-of-nine",
    scenario: chainOfNine,
    refuses: ["a0"],
  },
  {
    name: "chain-of-nine + swaps 9",
    scenario: join(chainOfNine, copies(chainOfFour, 9)),
    refuses: ["a0"],
  },
  {
    name: "impossible + swaps 9",
    scenario: join(
      {
        types: retiredTypes,
        old: retiredLoop.old,
        next: retiredLoop.next,
        forced: ["y"],
      },
      copies(chainOfFour, 9),
    ),
    between: [
      {
        code: [...retiredLoop.between, ...copies(chainOfFour, 9).old],
        failing: "create z",
      },
    ],
    refuses: ["y"],
  },
  ...fanOuts,
];
