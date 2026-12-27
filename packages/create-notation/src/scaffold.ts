import path from "node:path";
import fse from "fs-extra";
import { execSync } from "node:child_process";
import whichPmRuns from "which-pm-runs";
import { setBloodApp, setConfigApp, toNameSafe } from "./app-name";
import {
  findParentWorkspace,
  pnpmRequiresBuildChoice,
  pnpmWorkspace,
  pnpmWorkspaceFile,
} from "./pnpm";

const dirname = import.meta.dirname;

export async function scaffoldApp(
  appName: string,
  { blood, workspace }: { blood: boolean; workspace: boolean },
) {
  const appDir = path.resolve(appName);
  const runner = whichPmRuns();
  const packageManager = workspace ? "pnpm" : runner?.name || "npm";
  const parentWorkspace =
    packageManager === "pnpm" && findParentWorkspace(appDir);
  if (workspace && !parentWorkspace) {
    console.error(`No pnpm workspace found above ${appDir}.`);
    process.exitCode = 1;
    return;
  }

  await fse.ensureDir(appDir);

  const children = await fse.readdir(appDir);

  if (children.length) {
    console.error(
      `Directory ${path.relative(process.cwd(), appDir)} is not empty`,
    );
    process.exitCode = 1;
    return;
  }

  console.log(`\nCreating app from template...`);

  const templateDir = path.join(
    dirname,
    "../templates",
    blood ? "blood" : "starter",
  );

  await fse.copy(templateDir, appDir);
  await fse.writeFile(
    path.join(appDir, ".gitignore"),
    "node_modules/\ndist/\n.env\n.notation/\n" + (blood ? ".blood/\n" : ""),
  );

  const packageJsonPath = path.join(appDir, "package.json");
  const packageJsonContent = await fse.readFile(packageJsonPath, "utf8");
  const packageJson = JSON.parse(packageJsonContent);

  const app = toNameSafe(appName);
  packageJson.name = app;
  const updatedPackageJson = JSON.stringify(packageJson, null, 2);

  await fse.writeFile(packageJsonPath, updatedPackageJson, {
    encoding: "utf8",
  });

  const configPath = path.join(
    appDir,
    blood ? "app/main.blood" : "notation.config.ts",
  );
  const config = await fse.readFile(configPath, "utf8");
  await fse.writeFile(
    configPath,
    blood ? setBloodApp(config, app) : setConfigApp(config, app),
    {
      encoding: "utf8",
    },
  );

  // Inside a pnpm workspace, pnpm reads `allowBuilds` from the workspace's own
  // file. A second file here would take the app out of that workspace.
  if (
    !parentWorkspace &&
    runner?.name === "pnpm" &&
    pnpmRequiresBuildChoice(runner.version)
  ) {
    await fse.writeFile(path.join(appDir, pnpmWorkspaceFile), pnpmWorkspace);
  }

  console.log(`Installing dependencies with ${packageManager}...`);

  const packages = ["cli", "aws", "cloudflare", "core", "resource", "std"];
  if (blood) packages.push("blood");
  const dependencies = packages.map(
    (name) => `@notation/${name}${workspace ? "@workspace:*" : ""}`,
  );
  const install = `${getPmInstallCommand(packageManager)} ${dependencies.join(" ")}`;
  const run = getPmRunCommand(packageManager);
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
    if (blood) {
      console.error(`Then run ${run} tools to build the CLI and simulator.`);
    }
    process.exitCode = 1;
    return;
  }

  if (blood) {
    console.log("Building the Blood CLI and simulator...");
    try {
      execSync(`${run} tools`, { cwd: appDir, stdio: "inherit" });
    } catch {
      console.error(
        `Install Blood 0.0.23 and a C compiler, then run ${run} tools in ${appName} to retry the build.`,
      );
      process.exitCode = 1;
      return;
    }
    console.log(`\n➜ cd ${appName}`);
    console.log(`➜ ${run} test`);
    console.log(`➜ ${run} plan`);
    const separator = packageManager === "npm" ? " --" : "";
    console.log(`➜ ${run} sim${separator} GET /todos`);
    console.log(
      "\nFor a live deploy, install Zig and zip. Set AWS credentials, AWS_REGION, CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.",
    );
    console.log(
      "Run git init if you're outside a Git repository. The state token goes in app/.env.",
    );
    console.log(`➜ ${run} deploy${separator} --live`);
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
  console.log(`➜ ${run} viz`);
  console.log(`➜ ${run} deploy`);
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
