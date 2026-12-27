import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bloodStateFile, saveStateUrl } from "../src/state-url";

const question = vi.fn<() => Promise<string>>();
const write = vi.fn();
vi.mock("node:readline/promises", () => ({
  createInterface: () => ({ question, write, once: vi.fn(), close: vi.fn() }),
}));

const url = "https://state.example.com";
const store = { name: "app", url };
const imports = `import * as cloudflare from "@notation/cloudflare/services";
import { defineConfig } from "@notation/core/config";`;
const state = `state: cloudflare.stateStore({ name: "app" })`;
const source = `${imports}\nexport default defineConfig({ ${state} });\n`;
const updated = source.replace('name: "app"', `name: "app", url: "${url}"`);
let dir: string;
let file: string;
const read = () => readFileSync(file, "utf8");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "notation-state-"));
  mkdirSync(join(dir, "app"));
  file = join(dir, "app", "notation.config.ts");
  writeFileSync(file, source);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  question.mockReset();
  write.mockReset();
  rmSync(dir, { recursive: true, force: true });
});

it("edits only the inline state store and preserves comments and CRLF", async () => {
  const original =
    `import { stateStore as store } from "@notation/cloudflare/services";
// 🌳
const other = store({ name: "other" });
export default { state: store({
  name: "app",
}) };`.replaceAll("\n", "\r\n");
  writeFileSync(file, original);
  await saveStateUrl(file, original, store, false);
  expect(read()).toBe(original.replace('"app",', `"app",\r\n  url: "${url}",`));
  expect(question).not.toHaveBeenCalled();
});

it("only pins a Blood store inside the package's source directory", () => {
  const root = join(dir, "app");
  const pkg = join(root, "package.blood");
  mkdirSync(join(root, "blood"));
  symlinkSync(dir, join(root, "elsewhere"), "junction");
  const manifest = (src: string) => `Package {
    name: "shop" // src: "elsewhere"
    ${src}
    deps: [Dep { name: "notation" }]
  }`;
  expect(bloodStateFile(pkg, manifest(""))).toBe(join(root, "main.blood"));
  expect(bloodStateFile(pkg, manifest('src: "blood"'))).toBe(
    join(root, "blood", "main.blood"),
  );
  for (const src of ["..", "elsewhere", "/tmp", "blood/.."]) {
    expect(bloodStateFile(pkg, manifest(`src: "${src}"`))).toBeUndefined();
  }
});

it("pins a literal Blood store and leaves an existing or computed URL alone", async () => {
  file = join(dir, "app", "main.blood");
  const code = `let store = notation.SharedState {
    name: "app",
    token: .Generate(.Dotenv { path: ".env", key: "TOKEN" }),
}`;
  const pinned = code.replace('"app",', `"app",\n    url: "${url}",`);
  writeFileSync(file, code);
  await saveStateUrl(file, code, store, false);
  expect(read()).toBe(pinned);
  for (const original of [
    pinned,
    pinned.replace(`"${url}"`, "endpoint()"),
    code.replace('"app"', "worker_name()"),
    code + "\n" + code,
    "// " + code,
  ]) {
    writeFileSync(file, original);
    await saveStateUrl(file, original, store, false);
    expect(read()).toBe(original);
  }
});

it.each([
  source.replace('name: "app"', 'name: "another-store"'),
  source.replace("@notation/cloudflare/services", "somewhere-else"),
  source.replace("defineConfig({", "factory({"),
  source.replace(state, `...config, ${state}`),
  source.replace(state, `${state}, state: other`),
  source.replace(state, `${state}, [key]: other`),
  source.replace(state, `state: dynamic`),
  source.replace('name: "app"', 'name: "app", ...options'),
  source.replace('name: "app"', 'name: "app", "url": existing'),
  source.replace('name: "app"', 'name: "app", [key]: value'),
  source.replace('name: "app"', "name: getName()"),
  source.replace('{ name: "app" }', "options"),
  source + "{",
])("gives manual instructions for unsafe config %#", async (original) => {
  writeFileSync(file, original);
  await saveStateUrl(file, original, store, true);
  expect(read()).toBe(original);
  expect(console.error).toHaveBeenCalledWith(
    expect.stringContaining(`url: "${url}"`),
  );
  expect(question).not.toHaveBeenCalled();
});

it("does not overwrite edits made during provisioning", async () => {
  writeFileSync(file, "// changed");
  await saveStateUrl(file, source, store, true);
  expect(read()).toBe("// changed");
  expect(console.error).toHaveBeenCalledWith(
    expect.stringContaining("manually"),
  );
});

describe("commit offer", () => {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  beforeEach(() => {
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("config", "commit.gpgSign", "false");
    git("config", "core.hooksPath", "/dev/null");
    git("add", "app");
    git("commit", "-qm", "initial");
  });

  it("shows the diff and commits only the config with the edited message", async () => {
    writeFileSync(join(dir, "other"), "staged");
    git("add", "other");
    question.mockResolvedValueOnce("y").mockResolvedValueOnce("my message");
    await saveStateUrl(file, source, store, true);
    expect(process.stderr.write).toHaveBeenCalledWith(
      expect.stringContaining("+export default"),
    );
    expect(question).toHaveBeenNthCalledWith(
      2,
      "Edit commit message",
      expect.anything(),
    );
    expect(write).toHaveBeenCalledWith(expect.stringContaining("state store"));
    expect(git("log", "-1", "--format=%s")).toBe("my message");
    expect(git("show", "HEAD:app/notation.config.ts")).toBe(updated.trim());
    expect(git("diff", "--cached", "--name-only")).toBe("other");
  });

  it("leaves the saved config unstaged when the offer is declined", async () => {
    question.mockResolvedValueOnce("n");
    await saveStateUrl(file, source, store, true);
    expect(question).toHaveBeenCalledTimes(1);
    expect(read()).toBe(updated);
    expect(git("diff", "--cached", "--name-only")).toBe("");
    expect(git("log", "-1", "--format=%s")).toBe("initial");
  });

  it.each(["dirty", "staged", "untracked", "operation", "noninteractive"])(
    "saves without prompting: %s",
    async (mode) => {
      if (mode === "dirty" || mode === "staged") {
        writeFileSync(file, source + "// user");
      }

      if (mode === "staged") git("add", "app");
      if (mode === "untracked") git("rm", "--cached", "-q", file);
      if (mode === "operation") mkdirSync(join(dir, ".git", "rebase-merge"));
      await saveStateUrl(file, read(), store, mode !== "noninteractive");
      expect(read()).toContain(updated);
      expect(question).not.toHaveBeenCalled();
    },
  );

  it.each(["edit", "stage", "operation"])(
    "rechecks before committing: %s",
    async (mode) => {
      question.mockResolvedValueOnce("yes").mockImplementationOnce(async () => {
        if (mode === "edit") writeFileSync(file, updated + "// user");
        if (mode === "stage") git("add", "app");
        if (mode === "operation") {
          writeFileSync(
            join(dir, ".git", "MERGE_HEAD"),
            git("rev-parse", "HEAD"),
          );
        }

        return "commit";
      });
      await saveStateUrl(file, source, store, true);
      expect(question).toHaveBeenCalledTimes(2);
      expect(git("log", "-1", "--format=%s")).toBe("initial");
      expect(read()).toBe(mode === "edit" ? updated + "// user" : updated);
    },
  );
});
