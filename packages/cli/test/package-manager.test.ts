import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { packageManager } from "../src/package-manager";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "notation-pm-"));
});
afterEach(() => rmSync(dir, { recursive: true }));

it("uses the package manager that runs the CLI", () => {
  writeFileSync(path.join(dir, "yarn.lock"), "");
  expect(
    packageManager(dir, {
      npm_config_user_agent: "pnpm/11.17.0 npm/? node/v24",
    }),
  ).toBe("pnpm");
});

it("falls back to the nearest lockfile", () => {
  const app = path.join(dir, "apps/orders");
  mkdirSync(app, { recursive: true });
  writeFileSync(path.join(dir, "bun.lock"), "");
  expect(packageManager(app, {})).toBe("bun");
});

it("falls back to npm", () => {
  expect(packageManager(dir, {})).toBe("npm");
});
