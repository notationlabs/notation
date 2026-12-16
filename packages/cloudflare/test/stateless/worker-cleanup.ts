import { setTimeout as sleep } from "node:timers/promises";
import { expect } from "vitest";
import { api, runPrefix, type Project } from "../e2e";

export async function prepareWorker(project: Project, name: string) {
  const path = `/workers/workers/${name}`;
  expect((await api("GET", path)).status).toBe(404);
  project.onCleanup(async () => {
    for (let attempt = 1; ; attempt++) {
      const worker = await api("GET", path);

      if (worker.status === 404) return;

      expect(worker.success).toBe(true);
      expect(worker.result.tags).toContain(`notation:owner:${runPrefix}`);
      const deleted = await api("DELETE", path);

      if (deleted.success || deleted.status === 404) return;

      if (deleted.status < 500 || attempt === 3) {
        throw new Error(
          `Deleting ${name} failed (${deleted.status}): ${JSON.stringify(deleted.errors)}`,
        );
      }

      await sleep(5000);
    }
  });
  return path;
}
