import { setTimeout as sleep } from "node:timers/promises";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, inject } from "vitest";
import {
  Running,
  planNodes,
  type PlanNode,
  type Result,
} from "../test/helpers/project";
import { changes, type Engine } from "../test/helpers/checks";
import { Account, type Scenario } from "./account";
import { receipts } from "./targets";

export class Injected extends Error {}

export type Local = {
  advance(): Promise<void>;
  fetchWorker(name: string): Promise<string>;
};
export class Run {
  readonly account: Account;
  app = "";
  destroy = false;
  steps: string[] = [];
  constructor(
    readonly scenario: Scenario,
    readonly prefix: string,
    readonly dir: string,
    readonly env: NodeJS.ProcessEnv,
    readonly local?: Local,
    readonly failAfter?: number,
  ) {
    this.account = new Account(env, prefix);
    this.write("created.jsonl", "");
  }

  step(label: string) {
    this.steps.push(label);
    if (this.steps.length === this.failAfter) {
      throw new Injected("after " + label);
    }
  }

  write(file: string, value: string) {
    writeFileSync(join(this.dir, file), value);
  }
  read(file: string) {
    return readFileSync(join(this.dir, file), "utf8");
  }
  get created() {
    return receipts(this.dir, this.prefix);
  }

  start(args: string[], extra: NodeJS.ProcessEnv = {}) {
    return new Running(
      spawn(inject("notation"), args, {
        cwd: this.dir,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...this.env,
          RUN_PREFIX: this.prefix,
          COUNT_WRITES: this.local && args[0] !== "destroy" ? "1" : undefined,
          PATH: join(import.meta.dirname, "bin") + ":" + this.env.PATH,
          INVENTORY: `app=${this.prefix} ${this.app}`,
          ...extra,
        },
      }),
    );
  }

  async ok(args: string[], extra: NodeJS.ProcessEnv = {}) {
    const result = await this.start(args, extra).done;
    this.checkOutput(result, extra);
    if (
      this.local &&
      args[0] !== "destroy" &&
      existsSync(join(this.dir, "failed"))
    ) {
      throw new Injected("after a write");
    }
    if (result.code !== 0) {
      throw new Error(
        `notation ${args.join(" ")} failed\n${result.stderr}\n${result.stdout}`,
      );
    }
    return result.stdout;
  }

  checkOutput(result: Result, extra: NodeJS.ProcessEnv = {}) {
    for (const secret of [
      this.env.STATE_TOKEN,
      extra.CANDIDATE,
      this.env.CLOUDFLARE_API_TOKEN,
      this.env.AWS_SECRET_ACCESS_KEY,
    ]) {
      if (
        secret &&
        secret !== "fake" &&
        (result.stdout.includes(secret) || result.stderr.includes(secret))
      ) {
        throw new Error("CLI printed a secret");
      }
    }
  }

  async deploy(
    engine: Engine,
    extra: NodeJS.ProcessEnv = {},
    flags: string[] = [],
  ) {
    this.destroy = this.scenario !== "secrets";
    await this.ok(
      [
        "deploy",
        "--live",
        "--no-compile",
        "--yes",
        "--engine",
        engine,
        ...(this.destroy ? ["--concurrency", "1"] : []),
        ...flags,
      ],
      extra,
    );
    this.step(engine + " deploy");
  }

  async plan(engine: Engine, ...flags: string[]): Promise<PlanNode[]> {
    return planNodes(
      await this.ok(["plan", "--live", "--json", "--engine", engine, ...flags]),
    );
  }

  async settled(engine: Engine) {
    const nodes = await this.plan(engine);
    expect(nodes.length).toBeGreaterThan(0);
    expect(changes(nodes)).toEqual([]);
    this.step(engine + " no changes");
  }

  async cleanup() {
    const failures: unknown[] = [];
    const attempt = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (error) {
        failures.push(error);
      }
    };
    const created = receipts(this.dir, this.prefix, failures);
    if (this.destroy && !failures.length) {
      await attempt(async () => {
        for (const item of created) {
          if (item.kind === "workflow" || item.kind === "worker") {
            await this.account.verify(item);
          }
        }
        await this.ok(["destroy", "--live", "--yes", "--engine", "blood"]);
      });
    }
    // A replacement can create the new database after the Worker. Always
    // remove consumers and workflows before their Worker, then its bindings.
    for (const kind of [
      "consumer",
      "workflow",
      "worker",
      "database",
      "queue",
      "sqs",
    ]) {
      for (const item of created
        .filter((item) => item.kind === kind)
        .reverse()) {
        await attempt(() => this.account.remove(item));
      }
    }
    await attempt(async () => {
      const deadline = Date.now() + 65_000;
      for (;;) {
        const left = await this.account.leftovers(this.scenario);
        if (!left.length) return;
        if (this.env.FAKE_CLOUD || Date.now() >= deadline) {
          throw new Error("Left in the account: " + left.join(", "));
        }
        await sleep(2000);
      }
    });
    if (failures.length) {
      throw new AggregateError(
        failures,
        `Check ${this.prefix}. Kept ${this.dir}\n` + failures.join("\n"),
      );
    }
  }

  async test(body: (run: Run) => Promise<void>) {
    expect(await this.account.leftovers(this.scenario)).toEqual([]);
    try {
      await body(this);
    } catch (error) {
      try {
        await this.cleanup();
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], `${error}\n${cleanup}`);
      }
      throw error;
    }
    await this.cleanup();
  }
}
