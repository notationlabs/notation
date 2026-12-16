import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseEnv } from "node:util";

const key = "NOTATION_STATE_TOKEN";
const manual = `Set ${key} yourself and rerun.`;
const generate = () => randomBytes(32).toString("hex");

function save(root: string) {
  const git = spawnSync("git", ["check-ignore", "-q", "--", ".env"], {
    cwd: root,
    stdio: "ignore",
  });
  if (git.status !== 0) {
    throw new Error(`.env must be untracked and ignored by Git. ${manual}`);
  }

  const path = join(root, ".env");
  const before = lstatSync(path, { throwIfNoEntry: false });
  const unsafe = new Error(`Cannot safely append to .env. ${manual}`);
  if (before && (!before.isFile() || before.nlink !== 1)) throw unsafe;
  const flags = before
    ? constants.O_NOFOLLOW
    : constants.O_CREAT | constants.O_EXCL;
  const fd = openSync(
    path,
    constants.O_RDWR | constants.O_APPEND | flags,
    0o600,
  );
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      (before && (stat.dev !== before.dev || stat.ino !== before.ino))
    ) {
      throw unsafe;
    }

    const text = readFileSync(fd, "utf8");

    if (Object.hasOwn(parseEnv(text), key)) {
      throw new Error(`Refusing to overwrite ${key} in .env.`);
    }

    const newline = text.includes("\r\n") ? "\r\n" : "\n";
    const prefix = text && !text.endsWith("\n") ? newline : "";
    const token = generate();
    const entry = `${prefix}${key}=${token}${newline}`;

    if (parseEnv(text + entry)[key] !== token) throw unsafe;
    if (stat.mode & 0o077) fchmodSync(fd, 0o600);

    writeFileSync(fd, entry);
  } finally {
    closeSync(fd);
  }
}

export async function offerStateToken(root: string): Promise<void> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const controller = new AbortController();
  rl.once("close", () => controller.abort());
  let choice: string;
  try {
    choice = await rl.question(
      `The state store needs ${key}.\n` +
        "  1. Generate and save to a Git-ignored .env\n" +
        "  2. Generate and copy to the clipboard, then stop\n" +
        `  3. Cancel and set ${key} yourself\nChoose [3]: `,
      { signal: controller.signal },
    );
  } finally {
    rl.close();
  }
  switch (choice.trim()) {
    case "1":
      save(root);
      console.error(`Saved ${key} in .env. Back it up securely.`);
      return;
    case "2": {
      const command =
        process.platform === "darwin"
          ? "pbcopy"
          : process.platform === "win32"
            ? "clip.exe"
            : process.env.WAYLAND_DISPLAY
              ? "wl-copy"
              : "xclip";
      const args = command === "xclip" ? ["-selection", "clipboard"] : [];
      const result = spawnSync(command, args, {
        input: generate(),
        stdio: ["pipe", "ignore", "ignore"],
      });
      if (result.status !== 0) {
        throw new Error(`Could not copy to the clipboard. ${manual}`);
      }

      throw new Error(
        `Copied to the clipboard. Save the token securely, set ${key} and rerun.`,
      );
    }
    default:
      throw new Error(`Cancelled. ${manual}`);
  }
}
