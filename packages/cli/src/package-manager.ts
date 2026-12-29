import { existsSync } from "node:fs";
import path from "node:path";

const lockfiles = {
  "pnpm-lock.yaml": "pnpm",
  "yarn.lock": "yarn",
  "bun.lock": "bun",
  "bun.lockb": "bun",
  "package-lock.json": "npm",
} as const;

type PackageManager = (typeof lockfiles)[keyof typeof lockfiles];

/**
 * The package manager that runs the CLI, or else that of the nearest
 * lockfile at or above `dir`, or else npm.
 */
export function packageManager(
  dir = process.cwd(),
  env: Record<string, string | undefined> = process.env,
): PackageManager {
  const agent = env.npm_config_user_agent?.match(/^(pnpm|yarn|bun|npm)\//)?.[1];
  if (agent) return agent as PackageManager;
  for (let current = path.resolve(dir); ; current = path.dirname(current)) {
    for (const [file, manager] of Object.entries(lockfiles)) {
      if (existsSync(path.join(current, file))) return manager;
    }
    if (current === path.dirname(current)) return "npm";
  }
}

/** The command that starts a new project. */
export function createCommand(manager = packageManager()): string {
  return `${manager} create notation`;
}
