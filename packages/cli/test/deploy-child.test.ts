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
      stderr: PassThrough;
      kill: ReturnType<typeof vi.fn>;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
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
      heading: "12:20:31",
      spawn,
    });
    expect(calls[0]).not.toContain("--no-drift-detection");
  });

  it("deploys the existing build in a child CLI process", async () => {
    const { spawn, calls } = fakeSpawn([], 0);

    await deployInChild({
      deployment: { app: "orders-app", stage: "prod" },
      logger: logger(),
      heading: "12:20:31",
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

  it("shows the child's events under the heading", async () => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const event = {
      version: 1,
      event: "reconciler.resource.finished",
      resourceId: "aws:lambda:worker",
      resourceType: "aws/lambda/LambdaFunction",
      action: "update",
      outcome: "updated",
      durationMs: 400,
    };
    const finished = {
      version: 1,
      event: "reconciler.run.finished",
      status: "ok",
      durationMs: 400,
    };
    const { spawn } = fakeSpawn(
      [JSON.stringify(event), JSON.stringify(finished)],
      0,
    );

    await deployInChild({
      deployment: { app: "orders-app", stage: "prod" },
      logger: logger(),
      heading: "12:20:31  runtime/worker.ts",
      spawn,
    });

    const text = write.mock.calls.map(([chunk]) => chunk).join("");
    write.mockRestore();
    expect(text).toContain(
      "12:20:31  runtime/worker.ts\n~ aws:lambda:worker  0.4s\n\n✓ Deployed orders-app:prod",
    );
  });

  it("lists what a change would delete, and how to approve it", async () => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const { spawn } = fakeSpawn(
      [
        JSON.stringify({
          event: "approval.required",
          deletes: [{ id: "aws:sqs-queue:orders", data: "messages" }],
        }),
      ],
      3,
    );

    await deployInChild({
      deployment: { app: "orders-app", stage: "prod" },
      logger: logger(),
      heading: "12:20:31  infra/main.ts",
      spawn,
    });

    const text = write.mock.calls.map(([chunk]) => chunk).join("");
    write.mockRestore();
    expect(text).toBe(
      [
        "12:20:31  infra/main.ts",
        "✗ Not deployed, because it would delete data",
        "  - aws:sqs-queue:orders  and its messages",
        "",
        "To review and approve it, run this in another terminal:",
        "  notation deploy --stage prod",
        "",
      ].join("\n"),
    );
  });

  it("resolves with the exit code of a child that fails", async () => {
    const { spawn } = fakeSpawn([], 1);

    await expect(
      deployInChild({
        deployment: { app: "orders-app", stage: "prod" },
        logger: logger(),
        heading: "12:20:31",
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
      heading: "12:20:31",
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
      heading: "12:20:31",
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
      heading: "12:20:31",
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
    heading: "12:20:31",
    spawn: recordingSpawn,
  });

  expect(options[0]).toEqual({ stdio: ["ignore", "pipe", "pipe"] });
});
