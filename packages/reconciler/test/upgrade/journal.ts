/**
 * A journal: what a stopped process of `runDeployment` left in its directory,
 * as one JSON file. It holds the durable store as SQL, so that the store keeps
 * the tables of the release that wrote it.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Cloud, Decl } from "./problems";

export type Journal = {
  name: string;
  /** The commit of the release whose process stopped. */
  release: string;
  workflow?: "destroy";
  /** The resources in the code of the stopped deploy. */
  decl: Decl[];
  /** How far the clock of the deploy is ahead of the machine's, in ms. */
  skew: number;
  cloud: Cloud;
  store: string[];
};

const journals = path.join(import.meta.dirname, "journals");
const repo = path.join(import.meta.dirname, "../../../..");

export function writeJournal(
  dir: string,
  journal: Omit<Journal, "skew" | "cloud" | "store">,
): void {
  const read = (file: string) =>
    JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
  const content: Journal = {
    ...journal,
    skew: read("clock.json").skew,
    cloud: read("cloud.json"),
    store: dump(path.join(dir, "durable.sqlite")),
  };
  fs.mkdirSync(journals, { recursive: true });
  fs.writeFileSync(
    path.join(journals, `${journal.name.replace("/", "--")}.json`),
    // A recorded stack trace has the path of this checkout.
    JSON.stringify(content, null, 2).replaceAll(repo, "") + "\n",
  );
}

/** The journals of the last release, or of an older `release`. */
export function readJournals(release = ""): Journal[] {
  const dir = path.join(journals, release);
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")));
}

/** Writes the files of `journal` to `dir`, for the next process. */
export function restoreJournal(journal: Journal, dir: string): void {
  const write = (file: string, value: unknown) =>
    fs.writeFileSync(path.join(dir, file), JSON.stringify(value));
  write("clock.json", { skew: journal.skew });
  write("cloud.json", journal.cloud);
  const database = new DatabaseSync(path.join(dir, "durable.sqlite"));
  database.exec(["BEGIN", ...journal.store, "COMMIT"].join(";\n"));
  database.close();
}

function dump(file: string): string[] {
  const database = new DatabaseSync(file, { readOnly: true });
  const objects = database
    .prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'table' DESC, name",
    )
    .all() as { type: string; name: string; sql: string }[];
  const { user_version } = database.prepare("PRAGMA user_version").get()!;
  const rows = objects
    .filter(({ type }) => type === "table")
    .flatMap(({ name }) =>
      database
        .prepare(`SELECT * FROM "${name}"`)
        .all()
        .map(
          (row) =>
            `INSERT INTO "${name}" (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map(literal).join(", ")})`,
        ),
    );
  database.close();
  return [
    `PRAGMA user_version = ${user_version}`,
    ...objects.map(({ sql }) => sql),
    ...rows,
  ];
}

function literal(value: unknown): string {
  if (value === null) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  throw new Error(`Cannot write a ${typeof value} to a journal`);
}
