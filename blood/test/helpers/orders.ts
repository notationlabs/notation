import { cp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { inject } from "vitest";
import { Billing } from "./billing";
import type { Coordinator } from "./coordinator";
import {
  Project,
  type PlanNode,
  type Result,
  type RunOptions,
  planNodes,
} from "./project";

const workspace = join(import.meta.dirname, "../orders");
const packages = join(import.meta.dirname, "../../../packages");

export type Engine = "blood" | "typescript";

/**
 * The npm workspace in `test/orders`. It has a TypeScript app, and a package
 * with the provider classes that the app uses.
 */
export class Orders implements AsyncDisposable {
  private constructor(
    readonly project: Project,
    readonly billing: Billing,
  ) {}

  static async create(coordinator?: Coordinator): Promise<Orders> {
    const project = await Project.empty(coordinator, "apps/orders");
    await cp(workspace, project.root, { recursive: true });
    await install(project.root);
    return new Orders(project, await Billing.start());
  }

  /** Runs a command on the app with one of the engines. */
  run(engine: Engine, command: string[], env: RunOptions["env"] = {}) {
    const [name, ...flags] = command;
    const yes = name === "plan" ? [] : ["--yes"];
    const args = [name!, "--live", "--config", "notation.config.ts", ...yes];
    args.push(...flags);
    return this.project.run([...args, "--engine", engine], {
      env: { BILLING_URL: this.billing.url, BILLING_KEY: "sk-billing", ...env },
    });
  }

  /** Runs a command that has to succeed. */
  async ok(engine: Engine, ...command: string[]): Promise<Result> {
    const result = await this.run(engine, command);
    if (result.code !== 0) {
      throw new Error(
        `${command.join(" ")} on ${engine} exited with ${result.code}\n${result.stderr}\n${result.stdout}`,
      );
    }
    return result;
  }

  async plan(engine: Engine, ...flags: string[]): Promise<PlanNode[]> {
    const { stdout } = await this.ok(engine, "plan", "--json", ...flags);
    return planNodes(stdout);
  }

  /** Changes the text of a file in the workspace. */
  async edit(file: string, from: string, to: string): Promise<void> {
    const path = join(this.project.root, file);
    const text = await readFile(path, "utf8");
    if (!text.includes(from)) throw new Error(`${file} doesn't have ${from}`);
    await writeFile(path, text.replace(from, to));
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.billing[Symbol.asyncDispose]();
    await this.project[Symbol.asyncDispose]();
  }
}

/** Installs every package in the root folder only, as npm does. */
async function install(root: string): Promise<void> {
  const link = async (target: string, name: string) => {
    const path = join(root, "node_modules", name);
    await mkdir(dirname(path), { recursive: true });
    await symlink(target, path);
  };
  for (const name of [
    "aws",
    "build",
    "cli",
    "cloudflare",
    "core",
    "resource",
    "std",
  ]) {
    await link(join(packages, name), `@notation/${name}`);
  }
  await link(join(packages, "core/node_modules/valibot"), "valibot");
  await link(join(root, "packages/billing"), "@acme/billing");
  await link(inject("typescriptCli"), ".bin/notation");
}
