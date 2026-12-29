/** The checks of the state and the cloud that a deploy in this folder left. */

/** A resource in code. See `declare` in `deployment.mjs`. */
export type Decl = {
  id: string;
  cls: "Item" | "Rule" | "Gen" | "Found" | "Blind" | "Producer" | "Vault";
  name?: string;
  path?: string;
  link?: string;
  secretOf?: string;
};
type Record_ = {
  id: string;
  type: string;
  version: number;
  lastOperation: string;
  needsRead?: boolean;
  output?: { id?: string; name?: string };
  retired?: { output?: { id?: string; name?: string } }[];
};

export type Cloud = {
  live: Record<
    string,
    { type: string; name?: string; path?: string; secret?: string }
  >;
  issued: Record<string, string>;
  calls: string[];
};

/** What `runDeployment` returns with `inspect`. */
export type Snapshot = { records: Record_[]; cloud: Cloud };

const keyOf = (output?: { id?: string; name?: string }) =>
  output?.id ?? output?.name;
/** The calls that change the cloud. */
export const MUTATIONS = /^(create|update|delete|rotate) /;

/**
 * Lists what is wrong with the state and the cloud in `snapshot`: a resource
 * that no record owns, two live resources with one name, a key that two
 * records own, and a record whose resource is gone. With `final`, after a
 * deploy that completed, also a record that is not settled, a retired
 * instance, an old path, a revoked secret, and a count of resources that
 * differs from the code.
 */
export function findProblems(
  snapshot: Snapshot,
  decl: Decl[],
  final: boolean,
): string[] {
  const { cloud } = snapshot;
  // A source has a record, and nothing in the cloud.
  const records = snapshot.records.filter(
    ({ type }) => type !== "test/upgrade/vault",
  );
  decl = decl.filter(({ cls }) => cls !== "Vault");
  const found: string[] = [];
  const owned = new Map<string, string>();
  for (const record of records) {
    const keys = [record.output, ...(record.retired ?? []).map((i) => i.output)]
      .map(keyOf)
      .filter((key) => key !== undefined);
    for (const key of keys) {
      if (owned.has(key)) found.push(`key ${key} owned twice`);
      owned.set(key, record.id);
    }
  }
  for (const [key, item] of Object.entries(cloud.live)) {
    if (!owned.has(key)) {
      found.push(`LOST ${key} (${item.type}) is live, no record owns it`);
    }
  }
  const names = Object.values(cloud.live)
    .map((item) => item.name)
    .filter(Boolean);
  for (const name of new Set(names)) {
    if (names.filter((other) => other === name).length > 1) {
      found.push(`DUPLICATE ${name} live twice`);
    }
  }
  for (const record of records) {
    const key = keyOf(record.output);
    if (record.lastOperation !== "creating" && key && !cloud.live[key]) {
      found.push(`record ${record.id} -> ${key} is not live`);
    }
  }
  if (!final) return found;
  for (const d of decl) {
    const record = records.find(({ id }) => id === d.id);
    if (!record) {
      found.push(`no record for ${d.id}`);
      continue;
    }
    if (record.lastOperation === "creating") {
      found.push(`${d.id} still creating`);
    }
    if (record.needsRead) found.push(`${d.id} needsRead`);
    if (record.retired?.length) found.push(`${d.id} has retired instances`);
    const live = cloud.live[keyOf(record.output)!];
    if (live && d.path && live.path !== d.path) {
      found.push(`${d.id} path ${live.path}`);
    }
    if (
      live &&
      d.secretOf &&
      !Object.values(cloud.issued).includes(live.secret!)
    ) {
      found.push(`${d.id} holds revoked secret ${live.secret}`);
    }
  }
  for (const record of records) {
    if (!decl.some(({ id }) => id === record.id)) {
      found.push(`extra record ${record.id}`);
    }
  }
  if (Object.keys(cloud.live).length !== decl.length) {
    found.push(
      `live count ${Object.keys(cloud.live).length} != ${decl.length}`,
    );
  }
  return found;
}
