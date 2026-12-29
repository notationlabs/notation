import { readFileSync } from "node:fs";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { onTestFinished } from "vitest";

export const token = "state-token";

/** Starts the coordinator in a local workerd, and returns its URL. */
export async function startCoordinator(): Promise<URL> {
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: readFileSync(
        new URL("../../dist/services/runtime.mjs", import.meta.url),
        "utf8",
      ),
      compatibilityDate: "2026-10-12",
      compatibilityFlags: ["nodejs_compat"],
      host: "127.0.0.1",
      durableObjects: { STATE_DO: { className: "State", useSQLite: true } },
      bindings: { STATE_TOKEN: token, VERSION: { id: "v1" } },
    }),
  );
  onTestFinished(() => worker.dispose());
  return worker.ready;
}
