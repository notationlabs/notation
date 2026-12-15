import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { configPath } from "@notation/core";
import { deployInChild } from "../src/deploy-child";

function fakeSpawn(lines: string[], exitCode: number) {
  const calls: string[][] = [];
  const children: { kill: ReturnType<typeof vi.fn> }[] = [];
  const spawn = ((_cmd: string, args: string[]) => {
    calls.push(args);
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      kill: ReturnType<typeof vi.fn>;
    };
    child.stdout = new PassThrough();
    child.kill = vi.fn();
    children.push(child);
    setImmediate(() => {
      for (const line of lines) child.stdout.write(`${line}\n`);
      child.stdout.end();
      child.stdout.once("close", () => child.emit("close", exitCode));
    });
    return child;
  }) as any;
  return { spawn, calls, children };
}

const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

describe("deployInChild", () => {
  it("keeps provider reads enabled for stateless deploys", async () => {
    const { spawn, calls } = fakeSpawn([], 0);
    await deployInChild({
      deployment: { app: "orders", stage: "dev", state: false },
      logger: logger(),
      spawn,
    });
    expect(calls[0]).not.toContain("--no-drift-detection");
  });

  it("deploys the existing build in a child CLI process", async () => {
    const { spawn, calls } = fakeSpawn([], 0);

    await deployInChild({
      deployment: { app: "orders-app", stage: "prod" },
      logger: logger(),
      spawn,
    });

    expect(calls[0]).not.toContain("--execution-id");
    expect(calls[0]).toEqual(
      expect.arrayContaining([
        "deploy",
        "--config",
        configPath(),
        "--stage",
        "prod",
        "--json",
        "--no-compile",
        "--no-drift-detection",
      ]),
    );
  });

  it("relays the child's events to the logger without the wire version", async () => {
    const log = logger();
    const event = {
      level: "warn",
      event: "reconciler.provider.load-failed",
      provider: "@notation/aws",
      errorMessage: "not found",
    };
    const { spawn } = fakeSpawn([JSON.stringify({ version: 1, ...event })], 0);

    await deployInChild({
      deployment: { app: "orders-app", stage: "prod" },
      logger: log,
      spawn,
    });

    expect(log.warn).toHaveBeenCalledWith(
      "! could not load provider @notation/aws: not found",
    );
  });

  it("resolves with the exit code of a child that fails", async () => {
    const { spawn } = fakeSpawn([], 1);

    await expect(
      deployInChild({
        deployment: { app: "orders-app", stage: "prod" },
        logger: logger(),
        spawn,
      }),
    ).resolves.toBe(1);
  });

  it("passes a signal on to the child, and re-raises it once the child exits", async () => {
    const { spawn, children } = fakeSpawn([], 0);
    const proc = Object.assign(new EventEmitter(), { pid: 42, kill: vi.fn() });

    const deploying = deployInChild({
      deployment: { app: "orders-app", stage: "prod" },
      logger: logger(),
      spawn,
      proc: proc as any,
    });
    proc.emit("SIGTERM", "SIGTERM");
    // The child releases the deployment hold before it exits.
    expect(proc.kill).not.toHaveBeenCalled();
    await deploying;

    expect(children[0]!.kill).toHaveBeenCalledWith("SIGTERM");
    expect(proc.kill).toHaveBeenCalledWith(42, "SIGTERM");
    expect(proc.listenerCount("SIGINT")).toBe(0);
    expect(proc.listenerCount("SIGTERM")).toBe(0);
  });

  it("passes on every signal, and waits for the child to exit before it re-raises the first", async () => {
    const { spawn, children } = fakeSpawn([], 0);
    const proc = Object.assign(new EventEmitter(), { pid: 42, kill: vi.fn() });

    const deploying = deployInChild({
      deployment: { app: "orders-app", stage: "prod" },
      logger: logger(),
      spawn,
      proc: proc as any,
    });
    proc.emit("SIGINT", "SIGINT");
    proc.emit("SIGINT", "SIGINT");
    proc.emit("SIGTERM", "SIGTERM");
    // The handlers stay, so the parent outlives the child.
    expect(proc.listenerCount("SIGINT")).toBe(1);
    expect(proc.kill).not.toHaveBeenCalled();
    await deploying;

    expect(children[0]!.kill.mock.calls).toEqual([
      ["SIGINT"],
      ["SIGINT"],
      ["SIGTERM"],
    ]);
    expect(proc.kill.mock.calls).toEqual([[42, "SIGINT"]]);
    expect(proc.listenerCount("SIGINT")).toBe(0);
    expect(proc.listenerCount("SIGTERM")).toBe(0);
  });

  it("stops listening for signals once the child exits", async () => {
    const { spawn } = fakeSpawn([], 0);
    const proc = Object.assign(new EventEmitter(), { pid: 42, kill: vi.fn() });

    await deployInChild({
      deployment: { app: "orders-app", stage: "prod" },
      logger: logger(),
      spawn,
      proc: proc as any,
    });

    expect(proc.listenerCount("SIGINT")).toBe(0);
    expect(proc.listenerCount("SIGTERM")).toBe(0);
  });
});

it("gives the child no stdin", async () => {
  const { spawn } = fakeSpawn([], 0);
  const options: unknown[] = [];
  const recordingSpawn = ((cmd: string, args: string[], opts: unknown) => {
    options.push(opts);
    return spawn(cmd, args, opts);
  }) as any;

  await deployInChild({
    deployment: { app: "orders-app", stage: "prod" },
    logger: logger(),
    spawn: recordingSpawn,
  });

  expect(options[0]).toEqual({ stdio: ["ignore", "pipe", "inherit"] });
});
