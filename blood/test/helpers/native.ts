import { execFileSync } from "node:child_process";
import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";

/** Gives the CLI and every child only the native build tools. */
export async function nativePath(
  root: string,
  ...extra: string[]
): Promise<string> {
  const bin = join(root, ".bin");
  await mkdir(bin);
  const tools = ["blood", "clang", "ld", "git", "sh", "env", "pwd", ...extra];
  for (const tool of tools) {
    const path = execFileSync("which", [tool], {
      encoding: "utf8",
    }).trim();
    await symlink(path, join(bin, tool));
  }
  await symlink(join(import.meta.dirname, "bin/curl"), join(bin, "curl"));
  return bin;
}
