import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { expect, it } from "vitest";

const pkg = join(import.meta.dirname, "..");
const keys = { AWS_ACCESS_KEY_ID: "key", AWS_SECRET_ACCESS_KEY: "synthetic" };

const run = (tty: boolean, env: Record<string, string>) =>
  spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,process.stdout.isTTY=${tty}`,
      join(pkg, "dist/index.js"),
      "aws-credentials",
    ],
    {
      cwd: pkg,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        AWS_REGION: "eu-west-2",
        AWS_EC2_METADATA_DISABLED: "true",
        HOME: join(pkg, "test"),
        ...env,
      },
    },
  );

it("sends the credentials through the pipe and refuses a terminal", () => {
  const pipe = run(false, { ...keys, AWS_SESSION_TOKEN: "token" });
  expect(pipe.status, pipe.stderr).toBe(0);
  expect(JSON.parse(pipe.stdout)).toEqual({
    Version: 1,
    AccessKeyId: "key",
    SecretAccessKey: "synthetic",
    SessionToken: "token",
  });
  const terminal = run(true, keys);
  expect(terminal.status).toBe(1);
  expect(terminal.stdout + terminal.stderr).not.toContain("synthetic");
  expect(terminal.stderr).toContain("terminal");
});

it("sends the reason of the SDK if it finds none", () => {
  const { error } = JSON.parse(run(false, {}).stdout);
  expect(error).toContain("Could not load credentials from any providers");
});
