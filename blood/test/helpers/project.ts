import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { inject } from "vitest";
import { FakeCloud } from "./cloud";

const bin = join(import.meta.dirname, "bin");
const packages = join(import.meta.dirname, "../../../packages");
const deployment = "inventory:dev";

export type Result = {
  /** The exit code, or null if a signal ended it. */
  code: number | null;
  stdout: string;
  stderr: string;
};

export type StateRecord = {
  id: string;
  type: string;
  params: Record<string, unknown>;
  output: Record<string, unknown>;
  dependsOn?: string[];
  lastOperation: string;
  needsRead?: boolean;
  pendingUpdate?: unknown;
  retired?: unknown[];
};

export type PlanNode = {
  id: string;
  type: string;
  decision: string;
  deletes?: string | false;
  group?: { type: string; id: string };
  params: Record<string, unknown>;
  dependsOn: string[];
  replaceFields?: { name?: string }[];
  replaceOrder?: string;
  instanceHash?: string;
};

export function planNodes(stdout: string): PlanNode[] {
  return stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter(({ event }) => event === "plan.resource");
}

export type RunOptions = {
  /** Edits to the app, as `test/app/main.blood` reads them. */
  app?: string;
  env?: Record<string, string | undefined>;
  cwd?: string;
};

export class Running {
  readonly done: Promise<Result>;
  /** Resolves before `done` if the CLI leaves a curl behind. */
  readonly exited: Promise<void>;
  #child: ChildProcess;
  stdout = "";

  constructor(child: ChildProcess) {
    this.#child = child;
    let stderr = "";
    child.stdout!.on("data", (chunk) => (this.stdout += chunk));
    child.stderr!.on("data", (chunk) => (stderr += chunk));
    this.exited = new Promise((resolve) => child.on("exit", () => resolve()));
    this.done = new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code) =>
        resolve({ code, stdout: this.stdout, stderr }),
      );
    });
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.signal("SIGKILL");
    await this.exited;
  }

  /** Signals the CLI and every program it started, as a terminal does. */
  signal(signal: NodeJS.Signals): void {
    try {
      process.kill(-this.#child.pid!, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
}

/** The inventory app in a directory of its own, with a cloud of its own. */
export class Project {
  readonly cloud = new FakeCloud();

  private constructor(readonly dir: string) {}

  static async create(): Promise<Project> {
    const project = new Project(await mkdtemp(join(tmpdir(), "notation-")));
    await project.cloud.start();
    const build = join(project.dir, ".notation/build");
    await mkdir(build, { recursive: true });
    await writeFile(
      join(project.dir, "package.blood"),
      'Package { name: "inventory" }\n',
    );
    await copyFile(join(bin, "inventory"), join(build, "infra.bin"));
    // The TypeScript engine loads the provider packages from the app.
    const modules = join(project.dir, "node_modules/@notation");
    await mkdir(modules, { recursive: true });
    for (const name of ["aws", "cloudflare", "std"]) {
      await symlink(join(packages, name), join(modules, name));
    }
    return project;
  }

  /** A project with the same state, and a cloud with the same resources. */
  async clone(): Promise<Project> {
    const project = await Project.create();
    project.cloud.copy(this.cloud);
    if (existsSync(this.database)) {
      await copyFile(this.database, project.database);
    }
    return project;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.cloud.stop();
    await rm(this.dir, { recursive: true, force: true });
  }

  /** The variables that every command gets. None is a real credential. */
  env(options: RunOptions = {}): Record<string, string | undefined> {
    return {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: this.dir,
      TMPDIR: tmpdir(),
      FAKE_CLOUD: this.cloud.url,
      REAL_CURL: inject("curl"),
      FIXTURE_PROGRAM: inject("fixture"),
      NODE_OPTIONS: `--import=${join(import.meta.dirname, "loopback.mjs")}`,
      NOTATION_TYPESCRIPT_CLI: inject("typescriptCli"),
      INVENTORY: options.app ?? "",
      AWS_REGION: "eu-west-2",
      AWS_ACCESS_KEY_ID: "fake",
      AWS_SECRET_ACCESS_KEY: "fake",
      AWS_EC2_METADATA_DISABLED: "true",
      CLOUDFLARE_ACCOUNT_ID: "fake-account",
      CLOUDFLARE_API_TOKEN: "fake",
      ...options.env,
    };
  }

  start(args: string[], options: RunOptions = {}): Running {
    return new Running(
      spawn(inject("notation"), args, {
        cwd: options.cwd ?? this.dir,
        env: this.env(options) as NodeJS.ProcessEnv,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      }),
    );
  }

  run(args: string[], options?: RunOptions): Promise<Result> {
    return this.start(args, options).done;
  }

  /** Runs a command that has to succeed. */
  async ok(args: string[], options?: RunOptions): Promise<Result> {
    const result = await this.run(args, options);
    if (result.code !== 0) {
      throw new Error(
        `notation ${args.join(" ")} exited with ${result.code}\n${result.stderr}\n${result.stdout}`,
      );
    }
    return result;
  }

  deploy(app = "", ...flags: string[]): Promise<Result> {
    return this.ok(["deploy", "--live", "--no-compile", "--yes", ...flags], {
      app,
    });
  }

  destroy(app = "", ...flags: string[]): Promise<Result> {
    return this.ok(["destroy", "--live", "--yes", ...flags], { app });
  }

  async plan(app = "", ...flags: string[]): Promise<PlanNode[]> {
    const { stdout } = await this.ok(["plan", "--live", "--json", ...flags], {
      app,
    });
    return planNodes(stdout);
  }

  get database(): string {
    return join(this.dir, ".notation/workflows.db");
  }

  /** What the state says about each resource. */
  records = (): StateRecord[] => {
    return this.query(
      "SELECT state FROM stores WHERE store_name = 'notation/resource-state-v2' AND json_extract(state, '$.id') IS NOT NULL ORDER BY store_id",
    );
  };

  /** Who holds the deployment, or null. */
  holder(): { executionId: string; expiresAt: number } | null {
    return (
      this.query<{ lease: any }>(
        "SELECT state FROM stores WHERE store_name = 'notation/deployment-hold'",
      )[0]?.lease ?? null
    );
  }

  /** Lets the lease of a killed deploy run out, without the wait. */
  expireLease(): void {
    const holder = this.holder();
    if (!holder) return;
    this.setState("notation/deployment-hold", deployment, {
      version: 2,
      lease: { ...holder, expiresAt: 0 },
    });
  }

  setState(store: string, id: string, state: unknown): void {
    using db = new DatabaseSync(this.database, { timeout: 5000 });
    db.prepare(
      "UPDATE stores SET state = ? WHERE store_name = ? AND store_id = ?",
    ).run(typeof state === "string" ? state : JSON.stringify(state), store, id);
  }

  query<T = StateRecord>(sql: string): T[] {
    using db = new DatabaseSync(this.database, { timeout: 5000 });
    return db
      .prepare(sql)
      .all()
      .map((row) => JSON.parse(String(row.state)));
  }

  /** Writes a file at a path in the project. */
  async write(file: string, text: string): Promise<void> {
    await mkdir(dirname(join(this.dir, file)), { recursive: true });
    await writeFile(join(this.dir, file), text);
  }

  remove(file: string): Promise<void> {
    return rm(join(this.dir, file));
  }

  async fakeState(): Promise<StateRecord[]> {
    const file = join(this.dir, ".notation/fake/inventory--dev.json");
    return JSON.parse(await readFile(file, "utf8")).resources;
  }
}
