import { spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { parseEnv } from "node:util";
import { fromProjectRoot, projectRoot } from "@notation/core/paths";
import type { StatelessDeployContext } from "@notation/resource";
import { isErrorWithCode, recordSecretValue } from "@notation/utils";

function edit(text: string, key: string, value: string, existing: boolean) {
  const quote = ["", "'", '"', "`"].find(
    (q) =>
      (!q || !value.includes(q)) &&
      parseEnv(`${key}=${q}${value}${q}`)[key] === value,
  );
  const unsafe = new Error(
    `Cannot safely write ${key} as a single dotenv assignment`,
  );

  if (quote === undefined || /[\r\n\0]/.test(value)) throw unsafe;

  const entry = `${key}=${quote}${value}${quote}`;
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  let updated: string;

  if (existing) {
    const pattern = new RegExp(
      `^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=[^\\r\\n]*`,
      "gm",
    );
    const matches = text.match(pattern);

    if (
      matches?.length !== 1 ||
      parseEnv(matches.join(""))[key] !== parseEnv(text)[key]
    ) {
      throw unsafe;
    }

    updated = text.replace(pattern, () => entry);
  } else {
    const prefix = text && !text.endsWith("\n") ? newline : "";
    updated = `${text}${prefix}${entry}${newline}`;
  }

  const result = parseEnv(updated);

  if (
    result[key] !== value ||
    Object.entries(parseEnv(text)).some(
      ([name, old]) => name !== key && result[name] !== old,
    )
  ) {
    throw unsafe;
  }

  return updated;
}

export async function writeDotenv(
  { path, key }: { path: string; key: string },
  overwrite: boolean,
  load: () => Promise<unknown>,
  context: StatelessDeployContext,
) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) {
    throw new Error(`Invalid dotenv key: ${key}`);
  }

  const file = fromProjectRoot(path);
  const lock = `${file}.notation-lock`;
  const unsafe = new Error(`Cannot safely write ${path}`);

  const before = lstatSync(file, { throwIfNoEntry: false });

  if (before && (!before.isFile() || before.nlink !== 1)) throw unsafe;

  const text = before ? readFileSync(file, "utf8") : "";
  const current = parseEnv(text)[key];

  if (current !== undefined && !overwrite) {
    if (!current.trim()) throw new Error(`${key} is empty in ${path}`);
    return;
  }

  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (!isErrorWithCode(error, "EEXIST")) throw error;

    throw new Error(
      `${path} is locked. If no deployment is running, remove ${lock} and retry. It may contain staged credentials.`,
    );
  }

  try {
    const git = spawnSync("git", ["check-ignore", "-q", "--", file], {
      cwd: projectRoot(),
    });

    if (git.error) {
      throw new Error(
        `Install Git. Notation uses it to check that ${path} is ignored.`,
      );
    }
    // 1 means that the file isn't ignored, and 128 that there is no repository.
    if (git.status !== 0 && git.status !== 1) {
      throw new Error(
        `${path} would contain a credential, so it must be ignored by a Git repository, and this project isn't in one. Run git init, then try again.`,
      );
    }
    if (git.status !== 0) {
      throw new Error(`${path} must be untracked and ignored by Git`);
    }

    const value = await load();

    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`Expected a non-empty string for ${key}`);
    }

    recordSecretValue(value);

    if (value === current) return;

    const next = edit(text, key, value, current !== undefined);

    await context.change(
      current === undefined ? "create" : "update",
      async () => {
        // Keep a partially written file out of both the project index and subsequent reads.
        writeFileSync(`${lock}/.gitignore`, "*\n", { flag: "wx" });
        writeFileSync(`${lock}/next`, next, {
          mode: 0o600,
          flag: "wx",
          flush: true,
        });
        const now = lstatSync(file, { throwIfNoEntry: false });

        if (
          now?.dev !== before?.dev ||
          now?.ino !== before?.ino ||
          (now && (now.nlink !== 1 || readFileSync(file, "utf8") !== text))
        ) {
          throw unsafe;
        }

        renameSync(`${lock}/next`, file);
      },
    );
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
