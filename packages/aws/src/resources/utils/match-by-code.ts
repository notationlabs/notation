import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { ErrorKind } from "@notation/blueprints-core";

type Entry = {
  kind: ErrorKind;
  code?: string;
  calls?: string[];
};

/** The parts of an error of a Blueprints client that this module uses. */
type Failure = {
  call: string;
  code?: string;
  status?: number;
  matched?: unknown;
};

const entriesOf = new Map<string, Entry[]>();

/**
 * Sets what an error of a Blueprints client means, if the client doesn't know
 * it because the status differs from the one in the blueprint.
 *
 * The blueprints take the status from AWS's documentation, and the client only
 * recognises an error with the same code and status. But DAX, MemoryDB and
 * other services with a JSON protocol answer with 400 where the documentation
 * says 404, and OpenSearch answers with 404 where it says 409. Without this,
 * deploy would take a missing resource for a failure and could never create it.
 */
export function matchByCode(service: string, error: unknown): void {
  const failure = error as Failure | undefined;
  if (
    !(error instanceof Error) ||
    !failure?.code ||
    !failure.status ||
    failure.status >= 500 ||
    failure.matched !== undefined
  ) {
    return;
  }
  const entries = blueprintErrors(service).filter(
    ({ code, calls }) => code === failure.code && calls?.includes(failure.call),
  );
  // Entries with the same code can mean different things by their status or
  // message, and then the error stays unknown.
  const [entry] = entries;
  if (entry && entries.every(({ kind }) => kind === entry.kind)) {
    failure.matched = entry;
  }
}

/** Returns the errors of all blueprints of a service. */
function blueprintErrors(service: string): Entry[] {
  const known = entriesOf.get(service);
  if (known) return known;
  let entries: Entry[] = [];
  try {
    const name = `@notation/blueprints-aws-${service}`;
    const load = createRequire(import.meta.resolve(name));
    const folder = dirname(load.resolve(`${name}/package.json`));
    entries = readdirSync(folder)
      .filter((file) => file.endsWith(".json") && file !== "package.json")
      .flatMap((file) => (load(`${name}/${file}`).errors ?? []) as Entry[]);
  } catch {
    // A bundle doesn't have the files. The error then stays unknown.
  }
  entriesOf.set(service, entries);
  return entries;
}
