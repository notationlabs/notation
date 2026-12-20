import path from "node:path";
import fse from "fs-extra";
import { execSync } from "node:child_process";
import whichPmRuns from "which-pm-runs";
import { setConfigApp, toNameSafe } from "./app-name";

const dirname = path.dirname(new URL(import.meta.url).pathname);
const packageManager = whichPmRuns()?.name || "npm";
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

  console.log(`Installing dependencies with ${packageManager}...`);

  execSync(
    `${packageManagerInstallCommand} @notation/cli @notation/aws @notation/cloudflare @notation/core @notation/std`,
    {
      cwd: appDir,
      stdio: "inherit",
    },
  );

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
      return "pnpm";
    case "bun":
      // Bun reserves `bun deploy` for itself, and does not run the script.
      return "bun run";
    default:
      return "npm run";
  }
}
