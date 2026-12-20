import { existsSync } from "node:fs";
import path from "node:path";

export const pnpmWorkspaceFile = "pnpm-workspace.yaml";

/**
 * The workspace file that tells pnpm not to run esbuild's install script.
 * pnpm installs esbuild's binary as a separate package, so the script only
 * makes the `esbuild` command start faster. Notation doesn't use the command.
 */
export const pnpmWorkspace = `allowBuilds:
  # Notation doesn't need esbuild's install script.
  esbuild: false
`;

/**
 * Returns whether an install fails for a dependency with an install script
 * that `allowBuilds` doesn't mention. pnpm 10 only warns, and pnpm 9 refuses
 * a workspace file without `packages`.
 */
export function pnpmRequiresBuildChoice(version: string): boolean {
  return Number.parseInt(version, 10) >= 11;
}

/** Returns the path of the pnpm workspace file in a folder above `dir`. */
export function findParentWorkspace(dir: string): string | undefined {
  const parent = path.dirname(dir);
  if (parent === dir) return undefined;
  const file = path.join(parent, pnpmWorkspaceFile);
  return existsSync(file) ? file : findParentWorkspace(parent);
}
