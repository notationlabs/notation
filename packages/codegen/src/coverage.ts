import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadBlueprint, FieldIndex, type Blueprint } from "./blueprint.ts";
import { generate } from "./draft.ts";
import { decisions } from "./decisions.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));

function sample(blueprint: Blueprint) {
  const index = new FieldIndex(blueprint);
  const spec = decisions.parse({
    blueprint: blueprint.id,
    deletes: "unreviewed data",
  });
  const methodFor = (name: "create" | "read" | "update" | "delete") => {
    const calls =
      blueprint.operations.find((op) => op.name === name)?.steps[0]
        ?.oneOfCalls ?? [];
    const sends = (call: string, path: string) =>
      index
        .call(call)
        .sends.some((entry) => "field" in entry && entry.field === path);
    // A call for a zone can't address a resource whose key has an account.
    const scope = blueprint.identity.fields.filter((path) =>
      ["account_id", "zone_id"].includes(path),
    );
    const usable = calls.filter((call) =>
      scope.every((path) => sends(call, path)),
    );
    const chosen =
      (name === "update" && calls.find((call) => call.startsWith("PUT "))) ||
      (usable[0] ?? calls[0]);
    if (!chosen) return;
    if (calls.length > 1) spec[`${name}Call`] = chosen;
    return index.call(chosen);
  };
  const update = methodFor("update");
  const read = methodFor("read");
  const create = methodFor("create");
  for (const path of index.paths()) {
    const field = index.get(path);
    const top = index.ancestors(path).at(-1) ?? path;
    if (
      index.get(top).role === "output" &&
      !blueprint.identity.fields.includes(top)
    ) {
      continue;
    }
    if (
      !create?.sends.some((entry) => "field" in entry && entry.field === top) &&
      !blueprint.identity.fields.includes(top)
    ) {
      continue;
    }
    if (
      top === path &&
      update &&
      field.updatedBy?.includes(update.name) &&
      !field.sensitive &&
      !read?.returns.some(
        (entry) =>
          "field" in entry &&
          (entry.field === path || entry.field.startsWith(path + ".")),
      )
    ) {
      spec.fields[top] = { ...spec.fields[top], writeOnly: true };
    }
    if (field.references) {
      spec.fields[top] = { ...spec.fields[top], external: true };
    }
    if (
      top === path &&
      update &&
      field.updatedBy?.includes(update.name) &&
      !field.clearedBy?.includes(update.name) &&
      update.onOmittedFields !== "removed"
    ) {
      spec.fields[top] = { ...spec.fields[top], required: true };
    }
  }
  for (const entry of update?.sends ?? []) {
    if (!("field" in entry)) continue;
    const top = index.ancestors(entry.field).at(-1) ?? entry.field;
    if (
      index.get(top).role !== "output" &&
      !blueprint.identity.fields.includes(top) &&
      update!.onOmittedFields === undefined &&
      !index
        .get(entry.field)
        .requiredBy?.some(({ call }) => call === update!.name) &&
      !create?.sends.some(
        (sent) =>
          "field" in sent &&
          (index.ancestors(sent.field).at(-1) ?? sent.field) === top,
      )
    ) {
      spec.omitRequests.push(entry.path);
    }
  }
  const optional = new Set([
    "ClientToken",
    "Idempotency-Key",
    "is_default",
    "position",
    "position.index",
    "position.before",
    "position.after",
    "x-magic-new-hc-target",
    "name",
  ]);
  for (const call of [create, read, update, methodFor("delete")]) {
    if (!call) continue;
    for (const entry of call.sends) {
      if (
        !("field" in entry) &&
        optional.has(entry.path) &&
        !spec.omitRequests.includes(entry.path)
      ) {
        spec.omitRequests.push(entry.path);
      }
    }
  }
  return spec;
}

export function* coverage() {
  const cited = new Set<string>();
  for (const path of globSync("packages/cloudflare/src/resources/**/*.ts", {
    cwd: repo,
  })) {
    for (const match of readFileSync(repo + path, "utf8").matchAll(
      /`(cloudflare\/[\w/-]+)`/g,
    )) {
      cited.add(match[1]!);
    }
  }
  for (const pattern of [
    "cloudflare/node_modules/@notation/blueprints-cloudflare/*/*.json",
    "aws/node_modules/@notation/blueprints-aws-{sns,scheduler}/*.json",
  ]) {
    for (const path of globSync("packages/" + pattern, { cwd: repo })) {
      if (path.endsWith("/package.json")) continue;
      const blueprint = loadBlueprint(repo + path);
      if (!blueprint.id || cited.has(blueprint.id)) continue;
      const single = ["create", "read", "update", "delete"].every((name) => {
        const op = blueprint.operations.find((op) => op.name === name);
        return op?.steps.length === 1 && op.steps[0]!.oneOfCalls.length === 1;
      });
      const id = blueprint.id;
      try {
        const result = generate(blueprint, sample(blueprint));
        yield { id, single, result };
      } catch (error) {
        yield {
          id,
          single,
          error: (error as Error).message.replace(id + ": ", ""),
        };
      }
    }
  }
}

if (import.meta.main) {
  for (const row of coverage()) {
    console.log(row.id, row.single ? "CRUD" : "-", row.error ?? "generated");
  }
}
