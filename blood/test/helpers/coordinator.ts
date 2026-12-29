import { globSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

const bundle = createRequire(import.meta.url)
  .resolve("@notation/cloudflare/services")
  .replace(/index\.js$/, "runtime.mjs");

/** The token of every deployment. */
export const token = "state-token";

/** The Durable Object of one deployment. */
export type StateObject = {
  url: string;
  /** Its database. Tests only read it, because workerd has it open. */
  database: string;
  /** Moves the clock of the object forward. */
  advance(milliseconds: number): Promise<void>;
  /** Adds rows from the `stores` table of another object. */
  seed(rows: unknown[], deployment?: string): Promise<void>;
};

/** Notation's state coordinator in a local workerd. */
export class Coordinator {
  #worker: Miniflare;
  #directory: string;
  #objects = 0;

  private constructor(worker: Miniflare, directory: string) {
    this.#worker = worker;
    this.#directory = directory;
  }

  static async start(): Promise<Coordinator> {
    const directory = await mkdtemp(join(tmpdir(), "coordinator-"));
    const module = async (path: string, file: string) => ({
      type: "ESModule" as const,
      path,
      contents: await readFile(file, "utf8"),
    });
    const worker = new Miniflare({
      ...convertV4MiniflareOptions({
        modules: [
          await module(
            "main.mjs",
            join(import.meta.dirname, "coordinator-worker.mjs"),
          ),
          await module("runtime.mjs", bundle),
        ],
        compatibilityDate: "2026-10-12",
        compatibilityFlags: ["nodejs_compat"],
        host: "127.0.0.1",
        durableObjects: { STATE_DO: { className: "State", useSQLite: true } },
        bindings: { STATE_TOKEN: token, VERSION: { id: "test" } },
      }),
      resourcePersistencePath: directory,
    });
    await worker.ready;
    return new Coordinator(worker, directory);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.#worker.dispose();
    await rm(this.#directory, { recursive: true, force: true });
  }

  async createObject(deployment = "inventory:dev"): Promise<StateObject> {
    const name = `project-${++this.#objects}`;
    const namespace = await this.#worker.getDurableObjectNamespace("STATE_DO");
    const id = namespace.idFromName(name);
    const object = namespace.get(id) as unknown as StateObject;
    const { host } = await this.#worker.ready;
    // The first call makes the database.
    await object.seed([], deployment);
    const [file] = globSync(`**/${id}.sqlite`, { cwd: this.#directory });
    return {
      url: `ws://${host}/${name}`,
      database: join(this.#directory, file!),
      advance: (milliseconds) => object.advance(milliseconds),
      seed: (rows) => object.seed(rows),
    };
  }
}
