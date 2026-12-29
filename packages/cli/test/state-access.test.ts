import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";

it("sends the state token through the pipe and refuses a terminal", () => {
  const pkg = join(import.meta.dirname, "..");
  const cwd = mkdtempSync(join(pkg, "test-state-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const url = "https://store.example.test";
  const token = "synthetic-store-token";
  writeFileSync(
    join(cwd, "notation.config.ts"),
    `import { sources } from "@notation/std/stateless";
    const source = new sources.Env("store", { config: { key: "TOKEN" } });
    export default { app: "shop", entry: "main.ts",
      state: { url: "${url}", token: source.credentials.value } };`,
  );
  const run = (tty: boolean) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,process.stdout.isTTY=${tty}`,
        join(pkg, "dist/index.js"),
        "state",
        "access",
        "--app",
        "shop",
        "--stage",
        "prod",
        "--url",
        url,
      ],
      { cwd, encoding: "utf8", env: { PATH: process.env.PATH, TOKEN: token } },
    );

  const pipe = run(false);
  expect(pipe.status, pipe.stderr).toBe(0);
  expect(JSON.parse(pipe.stdout)).toEqual({ url, token });
  const terminal = run(true);
  expect(terminal.stdout + terminal.stderr).not.toContain(token);
  expect(terminal.status).toBe(1);
  expect(terminal.stderr).toContain("terminal");
});
