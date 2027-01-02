/** @module-tag slow */
/**
 * What happens to a deploy that a process of one build started and that a
 * process of another build continues. A first process deploys and kills
 * itself at a point of the deploy. Then, from a copy of what it left, a
 * process of the next build either resumes the same execution, or starts a
 * fresh one after the lease ran out, after which the abandoned execution is
 * redelivered. A deploy of the same code follows each. Every process is a
 * real node process, on a durable SQLite store and a fake cloud in files.
 *
 * The pairs are `last->new`, from the last release to this checkout,
 * `old->new`, from the release before the apply graph, and `new->new`, this
 * checkout on both sides, as a control. The `batch/` cases run `chain->new`
 * instead of `old->new`: from v0.34.0, whose consumers of a credential each
 * take a turn of their own, to this checkout, whose consumers share a batch.
 * The cases of deletes run only from the last release and as a control. Each
 * old release is extracted with `git archive` into `tmp/upgrade/<rev>` and
 * built there once. Each case leaves its files in `tmp/upgrade/runs`.
 *
 * The test fails on a resource left without a record, a duplicate, or a
 * revoked secret, except in the windows that `KNOWN` lists, and on any
 * outcome that differs from `EXPECTED`. See "Upgrade Outcomes"
 * in docs/internals/durable-execution.md.
 */
import { execFile, execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import {
  findProblems,
  MUTATIONS,
  type Cloud,
  type Decl,
  type Snapshot,
} from "./problems";
import { writeJournal } from "./journal";

/** v0.32.1, the release before deploy and destroy ran as a graph. */
const OLD_REV = "8dbd32af";
/** v0.34.0, the release before the consumers of a credential shared batches. */
const CHAIN_REV = "d9eb85f2";
/** v0.45.0, the last release. Update it with each release. */
const LAST_REV = "e7325737";
const here = import.meta.dirname;
const repo = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  cwd: here,
  encoding: "utf8",
}).trim();
const cache = path.join(repo, "tmp", "upgrade");
const builds = {
  old: path.join(cache, OLD_REV),
  chain: path.join(cache, CHAIN_REV),
  last: path.join(cache, LAST_REV),
  new: repo,
};
const runs = path.join(cache, "runs");

/**
 * With RECORD_JOURNALS=1, the cases in `JOURNALS` write what the last release
 * left to `journals/`, which `resume.test.ts` continues in every pull request.
 */
const RECORD_JOURNALS = process.env.RECORD_JOURNALS === "1";
const JOURNALS = new Set([
  "create/effect-recorded",
  "replace/retired-delete-after",
  "rotate/rotate-recorded",
  "delete-first-source/before-decide",
  "delete-first-source/r-removed",
  "delete-first/a-removed",
  "delete-orphan/b-removed",
  "delete-destroy/b-removed",
  "delete-failed/graph-finished",
]);

/** Past the lease of the execution claim and of the deployment hold. */
const LEASE_PAST = 130_000;

type Kill = { at: string; match?: string };
type Case = {
  name: string;
  setup?: Decl[];
  decl: Decl[];
  /** Deploy unless set. Runs after the deploy of `setup`. */
  workflow?: "destroy";
  kill: Kill;
  /** Fails the delete of `name` in the first process. See `process.mjs`. */
  failDelete?: { name: string; how: "refused" | "lost" };
};

const pairs = [
  ["last", "new"],
  ["old", "new"],
  ["chain", "new"],
  ["new", "new"],
] as const;
type Pair = `${(typeof pairs)[number][0]}->${(typeof pairs)[number][1]}`;
/** The pairs that case `c` runs. */
const pairsOf = (c: Case) =>
  pairs.filter(([from]) => {
    if (from === "old") {
      // One case of a class that blocks deletes, which 0.32 can't continue.
      return (
        !/^(batch|delete-)/.test(c.name) ||
        c.name === "delete-first/r-delete-before"
      );
    }
    if (from === "chain") return c.name.startsWith("batch/");
    return true;
  });

const two: Decl[] = [
  { id: "a", cls: "Item" },
  { id: "b", cls: "Item", link: "a" },
];
// A key that the provider assigns, which deploy can look up by name, or not.
const found: Decl[] = [{ id: "a", cls: "Found", name: "fa" }];
const blind: Decl[] = [{ id: "a", cls: "Blind", name: "ba" }];
// A generated name, so that a change of path replaces it create-first.
const gen1: Decl[] = [{ id: "g", cls: "Gen", path: "/1" }];
const gen2: Decl[] = [{ id: "g", cls: "Gen", path: "/2" }];
// `d` is new, so its key is not in memory and deploy rotates the producer's.
const rot1: Decl[] = [
  { id: "p", cls: "Producer" },
  { id: "c", cls: "Item", secretOf: "p" },
];
const rot2: Decl[] = [...rot1, { id: "d", cls: "Item", secretOf: "p" }];
const batch: Decl[] = [...rot2, { id: "e", cls: "Item", secretOf: "p" }];

// `r` blocks the delete of `a`, so the replace of `a` deletes `r`, then `a`,
// and creates both again.
const rule1: Decl[] = [
  { id: "a", cls: "Item", path: "/1" },
  { id: "r", cls: "Rule", link: "a" },
];
const rule2: Decl[] = [
  { id: "a", cls: "Item", path: "/2" },
  { id: "r", cls: "Rule", link: "a" },
];
// The same, but `r` takes a value from a source.
const withVault = ([a, r]: Decl[]): Decl[] => [
  { id: "v", cls: "Vault" },
  a!,
  { ...r!, secretOf: "v" },
];

const createPoints = (res: string, key: string): [string, Kill][] => [
  [
    "creating-recorded",
    { at: "heap.writeStep", match: `^state:persist:${res}:creating$` },
  ],
  ["accepted-unrecorded", { at: "create:after", match: `^${key}$` }],
  [
    "effect-recorded",
    {
      at: "heap.writeStep",
      match: `^notation:deploy:${res}:create:remote:effect:0$`,
    },
  ],
  ["during-read", { at: "read" }],
  ["final-record", { at: "heap.writeStep", match: `^state:persist:${res}$` }],
  ["before-result", { at: "heap.writeStep", match: `^notation:hold:release$` }],
];

const deletePoints = (id: string): [string, Kill][] => [
  [`${id}-delete-before`, { at: "delete:before", match: `^${id}$` }],
  [`${id}-delete-after`, { at: "delete:after", match: `^${id}$` }],
  [
    `${id}-removed`,
    { at: "heap.writeStep", match: `^state:delete:${id}(:|$)` },
  ],
];
const releasePoint: [string, Kill] = [
  "before-result",
  { at: "heap.writeStep", match: `^notation:hold:release$` },
];

const cases: Case[] = [
  ...createPoints("a", "a").map(([point, kill]) => ({
    name: `create/${point}`,
    decl: two,
    kill,
  })),
  ...createPoints("a", "fa").map(([point, kill]) => ({
    name: `assigned-find/${point}`,
    decl: found,
    kill,
  })),
  ...createPoints("a", "ba").map(([point, kill]) => ({
    name: `assigned-nofind/${point}`,
    decl: blind,
    kill,
  })),
  ...(
    [
      ["accepted-unrecorded", { at: "create:after" }],
      [
        "effect-recorded",
        {
          at: "heap.writeStep",
          match: `^notation:deploy:g:replace:create:create:remote:effect:0$`,
        },
      ],
      ["final-record", { at: "heap.writeStep", match: `^state:persist:g$` }],
      ["retired-delete-before", { at: "delete:before" }],
      ["retired-delete-after", { at: "delete:after" }],
      [
        "before-result",
        { at: "heap.writeStep", match: `^notation:hold:release$` },
      ],
    ] as [string, Kill][]
  ).map(([point, kill]) => ({
    name: `replace/${point}`,
    setup: gen1,
    decl: gen2,
    kill,
  })),
  ...(
    [
      ["rotate-before", { at: "rotate:before" }],
      ["rotate-after", { at: "rotate:after" }],
      [
        "rotate-recorded",
        { at: "heap.writeStep", match: `^state:persist:p(:|$)` },
      ],
      ["consumer-update-before", { at: "update:before", match: "^c$" }],
      ["consumer-update-after", { at: "update:after", match: "^c$" }],
      ["new-consumer-created", { at: "create:after", match: "^d$" }],
      [
        "before-result",
        { at: "heap.writeStep", match: `^notation:hold:release$` },
      ],
    ] as [string, Kill][]
  ).map(([point, kill]) => ({
    name: `rotate/${point}`,
    setup: rot1,
    decl: rot2,
    kill,
  })),
  // `d` and `e` are new, so deploy rotates the key of `p` for them. On this
  // build, `c`, `d` and `e` share a batch, whose `obtain` node has other step
  // keys than the turns of v0.34.0, so a process of this build that
  // continues after a rotation rotates again.
  ...(
    [
      ["rotate-after", { at: "rotate:after" }],
      [
        "rotate-recorded",
        { at: "heap.writeStep", match: `^state:persist:p(:|$)` },
      ],
      ["consumer-created", { at: "create:after", match: "^d$" }],
    ] as [string, Kill][]
  ).map(([point, kill]) => ({
    name: `batch/${point}`,
    setup: rot1,
    decl: batch,
    kill,
  })),
  ...[
    [
      "before-decide",
      { at: "heap.writeStep", match: "^notation:prefetch$" },
    ] as [string, Kill],
    ...deletePoints("r"),
    ...deletePoints("a"),
    ["a-created", { at: "create:after", match: "^a$" }] as [string, Kill],
    releasePoint,
  ].flatMap(([point, kill]) => [
    { name: `delete-first/${point}`, setup: rule1, decl: rule2, kill },
    {
      name: `delete-first-source/${point}`,
      setup: withVault(rule1),
      decl: withVault(rule2),
      kill,
    },
  ]),
  ...[...deletePoints("b"), releasePoint].map(([point, kill]) => ({
    name: `delete-orphan/${point}`,
    setup: two,
    decl: [two[0]!],
    kill,
  })),
  ...[...deletePoints("b"), ...deletePoints("a"), releasePoint].map(
    ([point, kill]) => ({
      name: `delete-destroy/${point}`,
      setup: two,
      decl: two,
      workflow: "destroy" as const,
      kill,
    }),
  ),
  // The delete of `r` failed, and so did all of the graph, which takes no new
  // steps after its result is recorded.
  {
    name: "delete-failed/graph-finished",
    setup: rule1,
    decl: rule2,
    failDelete: { name: "r", how: "refused" as const },
    kill: { at: "heap.writeStep", match: "^notation:apply$" },
  },
  // The delete of `r` failed, and the process stopped before the deploy did.
  ...(["refused", "lost"] as const).map((how) => ({
    name: `delete-failed/${how}`,
    setup: rule1,
    decl: rule2,
    failDelete: { name: "r", how },
    kill: {
      at: "heap.writeStep",
      match: "^notation:deploy:a:replace:dependents:r:.*remote:attempt:0$",
    },
  })),
];

/**
 * The outcomes that the processes after the kill had: the resume of the same
 * execution, the fresh execution, and the redelivery of the abandoned one
 * after it. `resume` fails where the first build left a step of its own that
 * the next build has to redo: VersionConflict on the record that the earlier
 * write already advanced, or DeploymentHoldLostError once the old execution
 * released its hold. The redelivered execution fails for the same reasons,
 * or because the fresh one took the hold. "already-completed" means the kill
 * point was after the result.
 */
const EXPECTED: Record<
  string,
  Partial<Record<Pair, string>>
> = Object.fromEntries(
  cases.map(({ name }) => {
    const point = name.split("/")[1]!;
    const oldResumeFails =
      ["final-record", "before-result"].includes(point) ||
      (name.startsWith("replace/") && point.startsWith("retired-delete")) ||
      name === "rotate/new-consumer-created" ||
      name.startsWith("delete-first/");
    const chainResumeFails = name === "batch/consumer-created";
    // The first process recorded the failure, or left a replacement that
    // deploy doesn't take over. The last release fails these too.
    const resumeFails =
      name.startsWith("delete-failed/") || point === "a-created";
    // The execution had done its last step in the state and the cloud, or the
    // fresh one had nothing left to do.
    const staleCompletes =
      (point === "before-result" && !name.startsWith("rotate/")) ||
      name === "delete-orphan/b-removed" ||
      name === "delete-destroy/a-removed";
    return [
      name,
      {
        "last->new": `resume=${resumeFails ? "failed" : "completed"} fresh=completed stale=${staleCompletes ? "completed" : "failed"}`,
        // The fresh run gave the records their new IDs, so the old one stops.
        "old->new": `resume=${oldResumeFails ? "failed" : "completed"} fresh=completed stale=failed`,
        "chain->new": `resume=${chainResumeFails ? "failed" : "completed"} fresh=completed stale=failed`,
        "new->new": `resume=${resumeFails ? "failed" : "completed"} fresh=completed stale=${staleCompletes ? "completed" : "failed"}`,
      },
    ];
  }),
);

/**
 * Windows in which a deploy creates a resource again and the first one stays
 * in the cloud with no record. Each is a class whose key the provider
 * assigns and that has no `find`:
 *
 * - `accepted-unrecorded`: the process stopped after the provider accepted
 *   the create and before its result was recorded. No build can know the
 *   key. Both resume and fresh create again.
 * - `effect-recorded`: the key is in the result of the old execution's
 *   effect, which only that execution reads. Resume by the same build
 *   recovers it; a fresh execution creates again.
 * - `during-read`, `old->new` only: the old build recorded the key only after
 *   the read, so the record of a fresh execution has none. The new build
 *   records the key before the read.
 */
const unowned = (type: string) => [
  `LOST id-1 (test/upgrade/${type}) is live, no record owns it`,
];
const lost = [
  "LOST id-1 (test/upgrade/blind) is live, no record owns it",
  "DUPLICATE ba live twice",
];
const final = [...lost, "live count 2 != 1"];
const KNOWN: Record<string, string[]> = Object.fromEntries([
  // A failed delete keeps the record, until the next deploy finds out whether
  // the provider deleted the resource.
  ["delete-failed/lost last->new resume", ["record r -> r is not live"]],
  ["delete-failed/lost new->new resume", ["record r -> r is not live"]],
  ...(["last->new", "old->new", "new->new"] as Pair[]).flatMap((pair) => [
    [`assigned-nofind/accepted-unrecorded ${pair} resume`, final],
    [`assigned-nofind/accepted-unrecorded ${pair} resume repeat`, final],
    [`assigned-nofind/accepted-unrecorded ${pair} fresh`, final],
    [`assigned-nofind/accepted-unrecorded ${pair} fresh stale`, lost],
    [`assigned-nofind/accepted-unrecorded ${pair} fresh repeat`, final],
    [`assigned-nofind/effect-recorded ${pair} fresh`, final],
    [`assigned-nofind/effect-recorded ${pair} fresh stale`, lost],
    [`assigned-nofind/effect-recorded ${pair} fresh repeat`, final],
    ...(pair === "old->new"
      ? [
          [`assigned-nofind/during-read ${pair} fresh`, final],
          [`assigned-nofind/during-read ${pair} fresh stale`, lost],
          [`assigned-nofind/during-read ${pair} fresh repeat`, final],
        ]
      : []),
  ]),
]);

/**
 * The changes that a process makes to the cloud before it fails explicitly,
 * by case, pair and phase. Any other is a finding. The old build recorded
 * its rotation of `p` under a step key that this build doesn't replay, so
 * this build rotates `p` again. Its update of `c` then meets the record that
 * the old execution advanced, and fails, which leaves `c` on the revoked
 * value until the next deploy updates it.
 */
const CHANGES_BEFORE_FAILURE: Record<string, string[]> = {
  "rotate/new-consumer-created old->new resume": ["rotate p"],
  // Durable stops this one at its end, after it has done all of its work, as
  // it did not repeat the steps of the turns of v0.34.0.
  "batch/consumer-created chain->new resume": [
    "rotate p",
    "create e",
    "update d",
    "update c",
  ],
};

/** The errors with which a process may fail. Any other is a finding. */
const EXPLICIT =
  /^(VersionConflict: State version conflict for [\w:-]+: expected \d+, got \d+|DeploymentHoldLostError: |Diverged: |ResourcesFailedError: The deploy failed\.\nThese resources failed:\n  (\S*r: delete \S*r|\S*a: Cannot create the replacement of \S*a))/;

type Result = {
  outcome: string;
  error?: string;
  causes?: string[];
};

async function run(
  build: keyof typeof builds,
  dir: string,
  label: string,
  executionId: string,
  decl: Decl[],
  extra: Record<string, unknown> = {},
): Promise<Result> {
  const child = await promisify(execFile)(
    process.execPath,
    [
      path.join(here, "process.mjs"),
      JSON.stringify({
        build: builds[build],
        dir,
        label,
        executionId,
        decl,
        ...extra,
      }),
    ],
    { timeout: 120_000, killSignal: "SIGTERM" },
  ).catch((error) => error);
  if (child.signal === "SIGKILL") return { outcome: "killed" };
  try {
    return JSON.parse(child.stdout.trim().split("\n").pop()!);
  } catch {
    return {
      outcome: "crashed",
      error: (child.stderr || child.stdout).slice(-2000),
    };
  }
}

function advance(dir: string, ms: number) {
  const file = path.join(dir, "clock.json");
  const skew = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, "utf8")).skew
    : 0;
  fs.writeFileSync(file, JSON.stringify({ skew: skew + ms }));
}

/** The calls that the process with `label` made to the cloud. */
function callsOf(dir: string, label: string): string[] {
  const file = path.join(dir, "cloud.json");
  if (!fs.existsSync(file)) return [];
  const cloud: Cloud = JSON.parse(fs.readFileSync(file, "utf8"));
  return cloud.calls
    .filter((call) => call.startsWith(`${label} `))
    .map((call) => call.slice(label.length + 1));
}

/** Reads the state in `dir` with the `to` build, and checks it. */
async function problems(
  to: keyof typeof builds,
  dir: string,
  decl: Decl[],
  final: boolean,
): Promise<string[]> {
  const snapshot = (await run(to, dir, "inspect", "inspect", [], {
    inspect: true,
  })) as unknown as Partial<Snapshot>;
  if (!snapshot.records) return [`inspect failed: ${JSON.stringify(snapshot)}`];
  return findProblems(snapshot as Snapshot, decl, final);
}

type Phase = {
  outcome: string;
  error?: string;
  problems: string[];
  /** The calls of a failed process that change the cloud. */
  changes?: string[];
};

/**
 * Deploys the code of `c` again in `dir` with `to`, as a user who runs the
 * command again does. A deploy that still changes something is followed by
 * another, which must change nothing.
 */
async function repeat(
  to: keyof typeof builds,
  dir: string,
  prefix: string,
  c: Case,
): Promise<Phase> {
  advance(dir, LEASE_PAST);
  const { workflow } = c;
  const result = await run(to, dir, `${prefix}:e3`, "e3", c.decl, { workflow });
  const phase = {
    outcome: result.outcome,
    error: result.error,
    problems: await problems(to, dir, goal(c), result.outcome === "completed"),
  };
  if (
    callsOf(dir, `${prefix}:e3`).some((call) => MUTATIONS.test(call)) &&
    result.outcome === "completed"
  ) {
    advance(dir, 1_000);
    const again = await run(to, dir, `${prefix}:e4`, "e4", c.decl, {
      workflow,
    });
    expect(again.outcome).toBe("completed");
    expect(
      callsOf(dir, `${prefix}:e4`).filter((call) => MUTATIONS.test(call)),
    ).toEqual([]);
  }
  return phase;
}

/** What is left after `c` completes. */
const goal = (c: Case) => (c.workflow === "destroy" ? [] : c.decl);

/** Runs case `c` from build `from` to build `to`, and returns each phase. */
async function runCase(
  c: Case,
  from: keyof typeof builds,
  to: keyof typeof builds,
): Promise<Record<string, Phase>> {
  const base = path.join(runs, `${c.name.replace("/", "--")}--${from}-${to}`);
  fs.rmSync(base, { recursive: true, force: true });
  const first = path.join(base, "first");
  fs.mkdirSync(first, { recursive: true });
  if (c.setup) {
    expect((await run(from, first, "s0", "s0", c.setup)).outcome).toBe(
      "completed",
    );
    advance(first, 1_000);
  }
  const { workflow, kill, failDelete } = c;
  const killed = await run(from, first, "e1", "e1", c.decl, {
    workflow,
    kill,
    failDelete,
  });
  expect(killed, "the kill point was reached").toEqual({ outcome: "killed" });
  advance(first, LEASE_PAST);
  if (RECORD_JOURNALS && from === "last" && JOURNALS.has(c.name)) {
    writeJournal(first, {
      name: c.name,
      release: LAST_REV,
      workflow,
      decl: c.decl,
    });
  }

  const resumeDir = path.join(base, "resume");
  fs.cpSync(first, resumeDir, { recursive: true });
  const resumed = await run(to, resumeDir, "A:e1", "e1", c.decl, { workflow });
  const resume = {
    outcome: resumed.outcome,
    error: resumed.error,
    problems: await problems(
      to,
      resumeDir,
      goal(c),
      resumed.outcome === "completed",
    ),
    changes: callsOf(resumeDir, "A:e1").filter((call) => MUTATIONS.test(call)),
  };

  const freshDir = path.join(base, "fresh");
  fs.cpSync(first, freshDir, { recursive: true });
  const started = await run(to, freshDir, "B:e2", "e2", c.decl, { workflow });
  const fresh = {
    outcome: started.outcome,
    error: started.error,
    problems: await problems(
      to,
      freshDir,
      goal(c),
      started.outcome === "completed",
    ),
  };
  advance(freshDir, LEASE_PAST);
  const redelivered = await run(to, freshDir, "B:e1", "e1", c.decl, {
    workflow,
  });
  const stale = {
    outcome: redelivered.outcome,
    error: redelivered.error,
    problems: await problems(to, freshDir, goal(c), false),
    changes: callsOf(freshDir, "B:e1").filter((call) => MUTATIONS.test(call)),
  };
  return {
    resume,
    "resume repeat": await repeat(to, resumeDir, "A", c),
    fresh,
    "fresh stale": stale,
    "fresh repeat": await repeat(to, freshDir, "B", c),
  };
}

/** Builds this checkout's packages that the processes import. */
function buildNew() {
  execFileSync(
    "pnpm",
    ["exec", "turbo", "run", "build", "--filter=@notation/reconciler..."],
    { cwd: repo, stdio: "ignore" },
  );
}

/**
 * Extracts `rev` into `dir`, installs and builds it, unless an earlier run
 * did. An install from the pnpm store is tried first.
 */
function buildOld(rev: string, dir: string) {
  const done = path.join(dir, ".built");
  if (fs.existsSync(done)) return;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  execSync(`git archive ${rev} | tar -x -C "${dir}"`, {
    cwd: repo,
    stdio: "ignore",
  });
  const install = (offline: boolean) =>
    execFileSync(
      "pnpm",
      [
        "install",
        "--frozen-lockfile",
        "--ignore-scripts",
        ...(offline ? ["--offline"] : []),
        "--filter",
        "@notation/reconciler...",
      ],
      { cwd: dir, stdio: "ignore" },
    );
  try {
    install(true);
  } catch {
    install(false);
  }
  execFileSync(
    "pnpm",
    ["--filter", "@notation/reconciler...", "run", "build"],
    { cwd: dir, stdio: "ignore" },
  );
  fs.writeFileSync(done, rev);
}

describe.concurrent(
  `a deploy continued by another build, from ${LAST_REV}, ${OLD_REV} and ${CHAIN_REV}`,
  () => {
    beforeAll(() => {
      buildNew();
      buildOld(OLD_REV, builds.old);
      buildOld(CHAIN_REV, builds.chain);
      buildOld(LAST_REV, builds.last);
    }, 1_200_000);

    for (const c of cases) {
      for (const [from, to] of pairsOf(c)) {
        const pair: Pair = `${from}->${to}`;
        it(`${c.name} ${pair}`, { timeout: 300_000 }, async () => {
          const phases = await runCase(c, from, to);
          expect(
            `resume=${phases.resume!.outcome} fresh=${phases.fresh!.outcome} stale=${phases["fresh stale"]!.outcome}`,
          ).toBe(EXPECTED[c.name]![pair]);
          for (const [name, phase] of Object.entries(phases)) {
            expect(phase.problems, name).toEqual(
              KNOWN[`${c.name} ${pair} ${name}`] ?? [],
            );
            // An explicit failure, such as a replay that no longer reaches
            // its recorded outcome, must not have changed the cloud.
            if (phase.outcome === "failed") {
              expect(phase.error, name).toMatch(EXPLICIT);
              expect(phase.changes, name).toEqual(
                CHANGES_BEFORE_FAILURE[`${c.name} ${pair} ${name}`] ?? [],
              );
            }
          }
          expect(phases["resume repeat"]!.outcome).toBe("completed");
          expect(phases["fresh repeat"]!.outcome).toBe("completed");
        });
      }
    }
  },
);
