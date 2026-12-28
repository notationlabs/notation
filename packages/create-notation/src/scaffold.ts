import path from "node:path";
import fse from "fs-extra";
import { execSync } from "node:child_process";
import whichPmRuns from "which-pm-runs";
import { setConfigApp, toNameSafe } from "./app-name";
import {
  findParentWorkspace,
  pnpmRequiresBuildChoice,
  pnpmWorkspace,
  pnpmWorkspaceFile,
} from "./pnpm";

const dirname = path.dirname(new URL(import.meta.url).pathname);
const runner = whichPmRuns();
const packageManager = runner?.name || "npm";
const packageManagerInstallCommand = getPmInstallCommand(packageManager);

export async function scaffoldApp(appName: string) {
  const cwd = process.cwd();
  const appDir = path.join(cwd, appName);

  await fse.ensureDir(appDir);

  const children = await fse.readdir(appDir);

  if (children.length) {
    console.error(
      `Directory ${path.relative(process.cwd(), appDir)} is not empty`,
    );
    return;
  }

  console.log(`\nCreating app from template...`);

  const templateDir = path.join(dirname, "../templates/starter");

  await fse.copy(templateDir, appDir);
  await fse.writeFile(
    path.join(appDir, ".gitignore"),
    "node_modules/\ndist/\n.env\n",
  );

  const packageJsonPath = path.join(appDir, "package.json");
  const packageJsonContent = await fse.readFile(packageJsonPath, "utf8");
  const packageJson = JSON.parse(packageJsonContent);

  packageJson.name = appName;
  const updatedPackageJson = JSON.stringify(packageJson, null, 2);

  await fse.writeFile(packageJsonPath, updatedPackageJson, {
    encoding: "utf8",
  });

  const configPath = path.join(appDir, "notation.config.ts");
  const config = await fse.readFile(configPath, "utf8");
  await fse.writeFile(configPath, setConfigApp(config, toNameSafe(appName)), {
    encoding: "utf8",
  });

  // Inside a pnpm workspace, pnpm reads `allowBuilds` from the workspace's own
  // file. A second file here would take the app out of that workspace.
  let parentWorkspace: string | undefined;
  if (packageManager === "pnpm" && pnpmRequiresBuildChoice(runner!.version)) {
    parentWorkspace = findParentWorkspace(appDir);
    if (!parentWorkspace) {
      await fse.writeFile(path.join(appDir, pnpmWorkspaceFile), pnpmWorkspace);
    }
  }

  console.log(`Installing dependencies with ${packageManager}...`);

  const install = `${packageManagerInstallCommand} @notation/cli @notation/aws @notation/cloudflare @notation/core @notation/resource @notation/std`;
  try {
    execSync(install, { cwd: appDir, stdio: "inherit" });
  } catch {
    console.error(
      `\nThe project files are in ${appName}, but the install ended with the error above.`,
    );
    if (parentWorkspace) {
      console.error(
        `If pnpm ignored the build scripts of esbuild, set "esbuild: false" under "allowBuilds" in ${parentWorkspace}. Notation doesn't need them.`,
      );
    }
    console.error(`To finish the install, run this in ${appName}:\n${install}`);
    process.exitCode = 1;
    return;
  }

  console.log("\nSet AWS credentials and AWS_REGION for the app.");
  console.log(
    "Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN for the state store.",
  );
  console.log(
    "The first deploy saves the state token in .env. Run git init first if you're outside a Git repository.\n",
  );
  console.log(`➜ cd ${appName}`);
  console.log(`➜ ${getPmRunCommand(packageManager)} viz`);
  console.log(`➜ ${getPmRunCommand(packageManager)} deploy`);
}

function getPmInstallCommand(pm: string) {
  switch (pm) {
    case "yarn":
      return "yarn add";
    case "pnpm":
      return "pnpm add";
    case "bun":
      return "bun add";
    default:
      return "npm install";
  }
}

function getPmRunCommand(pm: string) {
  switch (pm) {
    case "yarn":
      return "yarn";
    case "pnpm":
      // `pnpm deploy` is a command of pnpm 10 and older.
      return "pnpm run";
    case "bun":
      // Bun reserves `bun deploy` for itself, and does not run the script.
      return "bun run";
    default:
      return "npm run";
  }
}
