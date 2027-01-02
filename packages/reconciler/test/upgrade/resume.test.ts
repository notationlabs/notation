/**
 * Continues deploys that the last release started and that stopped partway,
 * with the source of this checkout. `journals/` holds what the release left.
 * `journals/v0.40.0` holds those of the last release with the old resource
 * IDs, which `durable/old-run.ts` continues.
 * This is the part of `upgrade.test.ts` that runs in every pull request. That
 * test writes the journals, and covers more kill points and older releases.
 *
 * A failure means that a change added, renamed or moved a step, or changed
 * what a step returns, so that a deploy can't continue across the upgrade.
 * Don't record the journals again to make it pass. See "Upgrade Outcomes" in
 * docs/internals/durable-execution.md.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as sdk from "@notation/durable";
import * as durableRuntime from "@notation/durable/runtime";
import * as sqlite from "@notation/durable/sqlite/node";
import * as resource from "@notation/resource";
import pino from "pino";
import * as valibot from "valibot";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as durable from "../../src/durable";
import * as reconciler from "../../src/index";
import { runDeployment } from "./deployment.mjs";
import { readJournals, restoreJournal, type Journal } from "./journal";
import { findProblems, MUTATIONS, type Snapshot } from "./problems";

const modules = {
  durableRuntime,
  sqlite,
  sdk,
  durable,
  reconciler,
  resource,
  valibot,
  pino,
};

/** The changes that each deploy still has to make. */
const CHANGES: Record<string, string[]> = {
  "create/effect-recorded": ["create b"],
  "replace/retired-delete-after": [],
  // A new process does not hold the key, so it rotates it again.
  "rotate/rotate-recorded": ["rotate p", "update c", "create d"],
  "delete-first-source/before-decide": [
    "delete r",
    "delete a",
    "create a",
    "create r",
  ],
  "delete-first-source/r-removed": ["delete a", "create a", "create r"],
  "delete-first/a-removed": ["create a", "create r"],
  "delete-orphan/b-removed": [],
  "delete-destroy/b-removed": ["delete a"],
};

/** The release had failed this deploy, but had not reported it. */
const FAILED = "delete-failed/graph-finished";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "notation-resume-"));
  // A new process holds no credentials.
  reconciler.clearHeldCredentials();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const continueJournal = (journal: Journal, args: object = {}) => {
  restoreJournal(journal, dir);
  const { workflow, decl } = journal;
  return runDeployment(
    { dir, label: "new", executionId: "e1", workflow, decl, ...args },
    modules,
  );
};

const inspect = (): Promise<Snapshot> =>
  runDeployment(
    { dir, label: "inspect", executionId: "inspect", decl: [], inspect: true },
    modules,
  );

const changes = ({ cloud }: Snapshot) =>
  cloud.calls
    .filter((call) => call.startsWith("new "))
    .map((call) => call.slice("new ".length))
    .filter((call) => MUTATIONS.test(call));

describe.each([
  ["the last release", readJournals()],
  ["v0.40.0", readJournals("v0.40.0")],
])("a deploy that %s started", (_release, journals) => {
  const unfinished = journals.filter(({ name }) => name !== FAILED);
  it.each(unfinished.map((journal) => [journal.name, journal] as const))(
    "continues after %s",
    async (name, journal) => {
      const result = await continueJournal(journal);
      expect(result).toMatchObject({ outcome: "completed" });
      const snapshot = await inspect();
      const goal = journal.workflow === "destroy" ? [] : journal.decl;
      expect(findProblems(snapshot, goal, true)).toEqual([]);
      expect(changes(snapshot)).toEqual(CHANGES[name]);
    },
  );

  it("checks a source before it deletes what the release had not reached", async () => {
    const journal = journals.find(
      ({ name }) => name === "delete-first-source/before-decide",
    )!;
    const result = await continueJournal(journal, { failLoad: true });
    expect(result.outcome).toBe("failed");
    expect(result.error).toMatch(
      /Cannot recreate \S*\br\. Could not load \S*\bv\.value/,
    );
    expect(changes(await inspect())).toEqual([]);
  });

  it("marks a delete that the release had not started", async () => {
    const journal = journals.find(
      ({ name }) => name === "delete-first-source/before-decide",
    )!;
    const result = await continueJournal(journal, {
      failDelete: { name: "r", how: "lost" },
    });
    expect(result.outcome).toBe("failed");
    const { records } = await inspect();
    expect(records.find(({ id }) => /\br$/.test(id))).toMatchObject({
      pendingDelete: true,
    });
  });

  it("reports the failure of a graph that the release had finished", async () => {
    const journal = journals.find(({ name }) => name === FAILED)!;
    const result = await continueJournal(journal);
    expect(result.outcome).toBe("failed");
    expect(result.error).toContain("r: delete r refused");
    expect(changes(await inspect())).toEqual([]);
  });
});

describe("a deploy that v0.40.0 started", () => {
  const journals = readJournals("v0.40.0");

  it("stops before a delete that would lose data, as it did not ask", async () => {
    const journal = journals.find(
      ({ name }) => name === "delete-first-source/before-decide",
    )!;
    const result = await continueJournal(journal, { deletes: "rows" });
    expect(result.outcome).toBe("failed");
    expect(result.error).toContain("Run notation deploy again to review");
    expect(changes(await inspect())).toEqual([]);
  });

  it("stops before a delete if an interrupted update may have added data", async () => {
    const journal = structuredClone(
      journals.find(({ name }) => name === "delete-destroy/b-removed")!,
    );
    Object.assign(journal.cloud.live.a!, { size: 2 });
    const saved = '"id":"a","lastOperation"';
    const pending =
      '"id":"a","pendingUpdate":{"fields":["size"],"dependsOn":[]},"lastOperation"';
    // Both the record and the list of records that the release read.
    const changed = journal.store.filter((row) => row.includes(saved));
    expect(changed.length).toBeGreaterThan(1);
    journal.store = journal.store.map((row) => row.replace(saved, pending));
    const result = await continueJournal(journal, {
      deletes: ({ size }: { size: number }) => (size > 1 ? "rows" : false),
    });
    expect(result.outcome).toBe("failed");
    expect(result.error).toContain("Run notation destroy again to review");
    expect(changes(await inspect())).toEqual([]);
  });

  it.each(["delete-first/a-removed", "delete-orphan/b-removed"])(
    "does not ask about data that the release has deleted, after %s",
    async (name) => {
      const journal = journals.find((journal) => journal.name === name)!;
      const result = await continueJournal(journal, { deletes: "rows" });
      expect(result).toMatchObject({ outcome: "completed" });
    },
  );

  it("keeps the old IDs until the next deploy", async () => {
    const journal = journals.find(
      ({ name }) => name === "create/effect-recorded",
    )!;
    const ids = () => {
      const db = sqlite.createSqliteDb({
        path: path.join(dir, "durable.sqlite"),
      });
      const rows = db
        .query("SELECT state->>'id' AS id FROM stores WHERE state->>'id' > ''")
        .all() as { id: string }[];
      db.close();
      return rows.map(({ id }) => id).sort();
    };
    await continueJournal(journal);
    expect(ids()).toEqual(["a", "b"]);
    const next = { dir, label: "next", decl: journal.decl };
    await runDeployment({ ...next, executionId: "e2" }, modules);
    expect(ids()).toEqual([
      "Notation state v2 (upgrade the CLI)",
      "test:item:a",
      "test:item:b",
    ]);
    const { cloud } = await inspect();
    expect(cloud.calls.filter((call) => call.startsWith("next "))).toEqual([]);
  });

  it("stops when a later deploy has upgraded the IDs", async () => {
    const journal = journals.find(
      ({ name }) => name === "delete-first-source/before-decide",
    )!;
    restoreJournal(journal, dir);
    const later = { dir, label: "later", decl: journal.decl };
    expect(
      await runDeployment({ ...later, executionId: "e2" }, modules),
    ).toMatchObject({ outcome: "completed" });
    const result = await runDeployment(
      { dir, label: "new", executionId: "e1", decl: journal.decl },
      modules,
    );
    expect(result.outcome).toBe("failed");
    expect(result.error).toContain("no longer holds");
    expect(changes(await inspect())).toEqual([]);
  });
});
