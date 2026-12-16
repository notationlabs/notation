import { execFileSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { offerStateToken } from "../src/state-token";

const question = vi.fn<() => Promise<string>>();
vi.mock("node:readline/promises", () => ({
  createInterface: () => ({ question, once: vi.fn(), close: vi.fn() }),
}));

const clipboard = vi.fn();
vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return {
    ...actual,
    spawnSync: (command: string, args: string[], options: object) =>
      command === "git"
        ? actual.spawnSync(command, args, options)
        : clipboard(command, args, options),
  };
});

let root: string;
let file: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
const read = () => readFileSync(file, "utf8");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "notation-token-"));
  file = join(root, ".env");
  git("init", "-q");
  writeFileSync(join(root, ".gitignore"), ".env\n");
  vi.spyOn(console, "error").mockImplementation(() => {});
  question.mockResolvedValue("1");
});

afterEach(() => {
  vi.restoreAllMocks();
  clipboard.mockReset();
  rmSync(root, { recursive: true, force: true });
});

it("creates a private ignored .env without exporting or printing the token", async () => {
  const before = process.env.NOTATION_STATE_TOKEN;
  await offerStateToken(root);
  expect(/^NOTATION_STATE_TOKEN=[a-f0-9]{64}\n$/.test(read())).toBe(true);
  expect(statSync(file).mode & 0o077).toBe(0);
  expect(process.env.NOTATION_STATE_TOKEN === before).toBe(true);
  expect(
    JSON.stringify(vi.mocked(console.error).mock.calls).includes(
      read().split("=")[1]!.trim(),
    ),
  ).toBe(false);
});

it("preserves existing entries and inserts a missing newline", async () => {
  writeFileSync(file, "# comment\r\nOTHER=value");
  await offerStateToken(root);
  expect(
    /^# comment\r\nOTHER=value\r\nNOTATION_STATE_TOKEN=[a-f0-9]{64}\r\n$/.test(
      read(),
    ),
  ).toBe(true);
});

it("refuses even an empty existing assignment", async () => {
  const original = "export NOTATION_STATE_TOKEN = ''\n";
  writeFileSync(file, original);
  await expect(offerStateToken(root)).rejects.toThrow(/overwrite/);
  expect(read() === original).toBe(true);
});

it.each(["unignored", "tracked"])("refuses a %s file", async (state) => {
  writeFileSync(file, "");
  if (state === "tracked") git("add", "-f", ".env");
  else writeFileSync(join(root, ".gitignore"), "!.env\n");
  await expect(offerStateToken(root)).rejects.toThrow(/Git/);
  expect(statSync(file).size).toBe(0);
});

it.each(["symlink", "hardlink"])("refuses a %s", async (kind) => {
  const target = join(root, "other");
  writeFileSync(target, "");
  if (kind === "symlink") symlinkSync(target, file);
  else linkSync(target, file);
  await expect(offerStateToken(root)).rejects.toThrow(/safely/);
  expect(statSync(target).size).toBe(0);
});

it.each([0, 1])(
  "stops after clipboard exit %i and uses stdin only",
  async (status) => {
    question.mockResolvedValue("2");
    clipboard.mockReturnValue({ status });
    await expect(offerStateToken(root)).rejects.toThrow(
      status ? /Could not copy/ : /Save .*NOTATION_STATE_TOKEN.*rerun/,
    );
    const [command, args, options] = clipboard.mock.calls[0]!;
    expect(/^[a-f0-9]{64}$/.test(options.input)).toBe(true);
    expect(JSON.stringify([command, args]).includes(options.input)).toBe(false);
    expect(existsSync(file)).toBe(false);
  },
);

it.each(["", "3"])('cancels on "%s"', async (choice) => {
  question.mockResolvedValue(choice);
  await expect(offerStateToken(root)).rejects.toThrow(
    /Set NOTATION_STATE_TOKEN/,
  );
  expect(clipboard).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(false);
});
