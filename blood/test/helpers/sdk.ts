import { execFileSync } from "node:child_process";
import { cp, writeFile } from "node:fs/promises";
import { join } from "node:path";

const packages = join(import.meta.dirname, "../../packages");

/**
 * Copies the Blood packages that an app needs into `sdk` and `blueprints` in
 * `dir`. Leaves out the tests, and `verify`, which only the tests need.
 */
export async function copySdk(dir: string): Promise<void> {
  await cp(join(packages, "notation"), join(dir, "sdk"), {
    recursive: true,
    filter: (file) => !file.endsWith("_tests.blood"),
  });
  await cp(join(packages, "blueprints"), join(dir, "blueprints"), {
    recursive: true,
  });
  await writeFile(
    join(dir, "sdk/package.blood"),
    `Package {
    name: "notation"
    deps: [
        Dep { name: "blueprints", caps: [] },
        Dep { name: "regex", source: .Blood, caps: [] },
    ]
}
`,
  );
}

/**
 * Writes `package.lock` for the workspace in `dir`. Works offline, because
 * `blood pkg fetch` in this repo has already downloaded the packages.
 */
export function lockPackages(dir: string): void {
  execFileSync("blood", ["pkg", "lock", "--offline"], {
    cwd: dir,
    stdio: ["ignore", "ignore", "inherit"],
  });
}
