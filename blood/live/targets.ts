import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Created = {
  kind: "worker" | "database" | "queue" | "workflow" | "consumer" | "sqs";
  name: string;
  id: string;
  parent?: string;
};

export function target({ kind, name, id, parent }: Created) {
  const key = encodeURIComponent(id);
  return {
    sqs: id,
    worker: "/workers/workers/" + encodeURIComponent(name),
    workflow: "/workflows/" + encodeURIComponent(name),
    database: "/d1/database/" + key,
    queue: "/queues/" + key,
    consumer: `/queues/${encodeURIComponent(parent ?? "")}/consumers/${key}`,
  }[kind];
}

export function receipts(dir: string, prefix: string, errors?: unknown[]) {
  const lines = readFileSync(join(dir, "created.jsonl"), "utf8").split("\n");
  const created = new Map<string, Created>();
  for (const line of lines) {
    if (!line) continue;
    try {
      const item: Created = JSON.parse(line);
      if (!item.name?.startsWith(prefix + "-") || !item.id || !target(item)) {
        throw new Error("Unconfirmed " + item.kind);
      }
      // A workflow PUT can update an existing workflow. Only keep the ID
      // from the first successful PUT.
      if (!created.has(target(item))) created.set(target(item), item);
    } catch (error) {
      // A partial last line must not prevent cleanup of earlier creates.
      if (!errors) throw error;
      errors.push(error);
    }
  }
  return [...created.values()];
}
