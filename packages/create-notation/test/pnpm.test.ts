import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findParentWorkspace, pnpmRequiresBuildChoice } from "../src/pnpm";

describe("pnpmRequiresBuildChoice", () => {
  it.each([
    ["9.15.9", false],
    ["10.34.10", false],
    ["11.6.0", true],
    ["12.30.1", true],
  ])("for pnpm %s is %s", (version, expected) => {
    expect(pnpmRequiresBuildChoice(version)).toBe(expected);
  });
});

describe("findParentWorkspace", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "create-notation-"));
    await mkdir(path.join(root, "apps/my-app"), { recursive: true });
  });

  afterEach(() => rm(root, { recursive: true, force: true }));

  it("finds the workspace file in a folder above the app", async () => {
    const file = path.join(root, "pnpm-workspace.yaml");
    await writeFile(file, "packages:\n  - apps/*\n");
    expect(findParentWorkspace(path.join(root, "apps/my-app"))).toBe(file);
  });

  it("ignores a workspace file in the app's own folder", async () => {
    const app = path.join(root, "apps/my-app");
    await writeFile(path.join(app, "pnpm-workspace.yaml"), "");
    expect(findParentWorkspace(app)).toBeUndefined();
  });
});
