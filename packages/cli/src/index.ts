#!/usr/bin/env node
import {
  CommanderError,
  InvalidArgumentError,
  Option,
  program,
} from "commander";
import { existsSync } from "node:fs";
import { version } from "../package.json";
import { CliError, ExitCode, withoutChanges } from "./cli-error";
import { compile } from "./compile";
import { bloodState } from "./blood-state";
import { bloodDeployment } from "./blood";
import { deploy, parseOverrides } from "./deploy";
import { destroy } from "./destroy";
import {
  graph,
  buildFiles,
  sources,
  bloodStateless,
  bloodGraph,
} from "./graph";
import { plan } from "./plan";
import { resolveOutputMode } from "./output";
import { formatHelp, recoveryOptions } from "./help";
import { defaultLogger } from "./logger";
import { createCommand } from "./package-manager";
import { styler } from "./style";
import { runWithErrorHandling } from "./run-with-error-handling";
import { visualise } from "./visualise";
import { watch } from "./watch";
import { connectState, deployStateStore } from "./state";
import { bloodDashboard, dashboard } from "./dashboard";
import {
  NodeDurableRuntime,
  configPath,
  loadProject,
  resolveDeployment,
  resolveDeploymentId,
  resolveDeploymentIdentity,
  resolveBuild,
  setConfigFile,
} from "@notation/core";

// Maps stack frames in the compiled infra bundle back to the user's source,
// so a resource's declaredAt names the source file. Only modules loaded after
// this call are mapped, and the bundle is imported later.
process.setSourceMapsEnabled(true);

const configOption = ["--config <path>", "Config file to use"] as const;
const stageOption = ["--stage <stage>", "Stage to use"] as const;
const jsonOption = ["--json", "Print an event as JSON on each line"] as const;
const collect = (value: string, previous: string[] = []) => [
  ...previous,
  value,
];
const recoveryOption = (flags: string, description: string) =>
  new Option(flags, description)
    .argParser<string[]>(collect)
    .helpGroup(recoveryOptions);
const replaceOption = (hash: string) =>
  recoveryOption(
    `--replace <id${hash}>`,
    "Replace this resource, even if its params haven't changed (repeatable)",
  );
const credentialOption = (hash: string) =>
  recoveryOption(
    `--credential <id.credential${hash}=variable>`,
    "Take the value of a credential from an environment variable (repeatable)",
  );
const overrideLossProtectionOption = () =>
  recoveryOption(
    "--override-loss-protection <id>",
    "Replace a resource in --replace, even if its class refuses (repeatable)",
  );
const concurrencyOption = () =>
  new Option(
    "--concurrency <count>",
    "How many resources to change at once (default 10)",
  ).argParser((value) => {
    const count = Number(value);
    if (!Number.isInteger(count) || count < 1) {
      throw new InvalidArgumentError("Give a whole number of at least 1.");
    }
    return count;
  });
const prettyOption = () => new Option("--pretty", "Indent the JSON");

program
  .name("notation")
  .usage("[command]")
  .version(version, "-v, --version", "Print the version")
  .helpOption("-h, --help", "Print help for the command")
  .helpCommand(false)
  .configureHelp({ formatHelp })
  .configureOutput({
    outputError: (text, write) =>
      write(
        `${styler(process.stderr)("red", "✗")} ${text.replace(/^error: /, "")}`,
      ),
  })
  .exitOverride();

program
  .command("compile")
  .option(...stageOption)
  .option(...configOption)
  .description("Build without deploying")
  .action(async (options) => {
    const project = await load(options);
    await compile(resolveBuild(project));
  });

program
  .command("dashboard")
  .addOption(new Option("--app <name>").hideHelp())
  .addOption(new Option("--blood-state <descriptor>").hideHelp())
  .addOption(new Option("--fake").hideHelp())
  .option(...configOption)
  .option(...stageOption)
  .description("Browse the state in a browser")
  .action(async (options) => {
    if (options.app !== undefined) {
      await bloodDashboard(options);
      return;
    }
    const project = await load(options);

    if (project.config.state === false) {
      throw new CliError("Dashboard is unavailable with state: false");
    }
    const deployment = resolveDeploymentIdentity(project, {
      stage: options.stage,
    });
    const runtime = await NodeDurableRuntime.open({
      deployment: { ...deployment, state: project.config.state },
    });

    await dashboard(runtime);
  });

program
  .command("deploy")
  .addOption(new Option("--blood-manifest").hideHelp())
  .addOption(new Option("--via-blood").hideHelp())
  .option(...configOption)
  .option(...stageOption)
  .description("Create or update your app")
  .option(...jsonOption)
  .addOption(prettyOption())
  .option("--no-compile", "Deploy the existing build")
  .option(
    "--no-drift-detection",
    "Don't check for changes made outside Notation",
  )
  .addOption(replaceOption("@hash"))
  .addOption(overrideLossProtectionOption())
  .addOption(credentialOption("@hash"))
  .addOption(concurrencyOption())
  .action(async (options) => {
    const deployment = await loadDeployment(options);
    await deploy(deployment, {
      output: resolveOutputMode(options),
      compile: options.compile,
      driftDetection: options.driftDetection,
      concurrency: options.concurrency,
      overrides: parseOverrides(options),
      config: options.config,
      viaBlood: options.viaBlood,
    });
  });

const stateCommand = program
  .command("state")
  .description("Manage the state store")
  .helpCommand(false);

stateCommand
  .command("connect", { hidden: true })
  .option(...configOption)
  .requiredOption("--app <name>")
  .requiredOption("--stage <stage>")
  .option("--url <origin>")
  .option("--store <name>")
  .option("--blood-state <descriptor>")
  .option("--deploy")
  .action(connectState);

stateCommand
  .command("deploy")
  .description("Create or upgrade the state store")
  .addOption(new Option("--app <name>").hideHelp())
  .addOption(new Option("--blood-state <descriptor>").hideHelp())
  .option(...configOption)
  .option(...stageOption)
  .option(...jsonOption)
  .addOption(prettyOption())
  .action(async (options) => {
    const { deployment, store } = options.bloodState
      ? {
          deployment: { app: options.app, stage: options.stage },
          store: await bloodState(JSON.parse(options.bloodState)),
        }
      : await projectStore(options);
    resolveDeploymentId(deployment);

    if (typeof store !== "object" || !("declare" in store)) {
      throw new Error(
        "Configure a managed state store to use notation state deploy.",
      );
    }

    const pretty = resolveOutputMode(options) === "text";
    const { runtime, url } = await deployStateStore(
      deployment,
      store,
      "state deploy",
      pretty,
    );
    runtime.close();
    console.log(pretty ? `State store: ${url}` : JSON.stringify({ url }));
  });

program
  .command("destroy")
  .option("--yes", "Destroy without asking")
  .addOption(new Option("--blood-manifest").hideHelp())
  .option(...configOption)
  .option(...stageOption)
  .description("Delete your app")
  .option(...jsonOption)
  .addOption(prettyOption())
  .addOption(concurrencyOption())
  .action(async (options) => {
    const deployment = await loadDeployment(options);
    if (deployment.state === false) {
      throw new CliError("Destroy is unavailable with state: false");
    }
    await destroy(deployment, {
      output: resolveOutputMode(options),
      concurrency: options.concurrency,
      yes: options.yes,
      config: options.config,
    });
  });

program
  .command("graph", { hidden: true })
  .addOption(new Option("--files").hideHelp())
  .addOption(new Option("--sources").hideHelp())
  .addOption(
    new Option("--providers <mode>").choices(["plan", "apply"]).hideHelp(),
  )
  .addOption(new Option("--apply-stateless").hideHelp())
  .addOption(new Option("--blood-stateless").hideHelp())
  .addOption(new Option("--blood-manifest").hideHelp())
  .option("--no-compile", "Read the existing build")
  .option(...configOption)
  .option(...stageOption)
  .description(
    "Print the resource graph as JSON, then read questions about params",
  )
  .action(async (options) => {
    if (options.sources) {
      await sources();
      return;
    }
    if (options.files) {
      await buildFiles();
      return;
    }
    if (options.bloodManifest) {
      await bloodGraph(options.providers);
      return;
    }
    if (options.bloodStateless) {
      await bloodStateless();
      return;
    }
    const deployment = resolveDeployment(await load(options), {
      stage: options.stage,
    });
    await graph(
      deployment,
      options.compile,
      options.applyStateless,
      options.providers,
    );
  });

program
  .command("plan")
  .addOption(new Option("--blood-manifest").hideHelp())
  .addOption(new Option("--via-blood").hideHelp())
  .option(...configOption)
  .option(...stageOption)
  .description("See what a deploy would change")
  .option(...jsonOption)
  .addOption(prettyOption())
  .addOption(replaceOption("[@hash]"))
  .addOption(overrideLossProtectionOption())
  .addOption(credentialOption("[@hash]"))
  .action(async (options) => {
    const deployment = await loadDeployment(options);
    if (deployment.state === false) {
      throw new CliError("Plan is unavailable with state: false");
    }
    await plan(deployment, {
      output: resolveOutputMode(options),
      overrides: parseOverrides(options),
      config: options.config,
      viaBlood: options.viaBlood,
    });
  });

program
  .command("viz")
  .option(...configOption)
  .option(...stageOption)
  .description("Print a link to a diagram")
  .action(async (options) => {
    const project = await load(options);
    await visualise(resolveDeployment(project, { stage: options.stage }));
  });

program
  .command("watch")
  .addOption(new Option("--blood-cli <executable>").hideHelp())
  .option(...configOption)
  .option(...stageOption)
  .description("Deploy each time you save")
  .action(async (options) => {
    const project = await load(options);
    const deployment = resolveDeployment(project, { stage: options.stage });

    if (typeof deployment.state === "object" && !deployment.state.url) {
      throw new Error(
        "State store has no URL. Run notation state deploy first.",
      );
    }

    await watch(deployment, { bloodCli: options.bloodCli });
  });

async function projectStore(options: { stage?: string; config?: string }) {
  const project = await load(options);
  return {
    deployment: resolveDeploymentIdentity(project, { stage: options.stage }),
    store: project.config.state,
  };
}

async function loadDeployment(options: {
  bloodManifest?: boolean;
  stage?: string;
  config?: string;
}) {
  if (options.bloodManifest) {
    if (options.config) {
      throw new CliError("A Blood manifest supplies its own config");
    }
    return withoutChanges(() => bloodDeployment(options.stage));
  }
  const project = await load(options);
  return withoutChanges(() =>
    resolveDeployment(project, { stage: options.stage }),
  );
}

async function load(options: { config?: string }) {
  if (options.config !== undefined) setConfigFile(options.config);
  if (!existsSync(configPath())) {
    throw options.config === undefined
      ? new CliError("No notation.config.ts found for this project", {
          fix: {
            text: "To start a new project, run:",
            command: createCommand(),
          },
        })
      : new CliError(`Config file not found: ${configPath()}`);
  }
  return withoutChanges(loadProject);
}

process.exitCode = await runWithErrorHandling(
  () => withUsageErrors(() => program.parseAsync(process.argv)),
  {
    logger: defaultLogger,
    command: process.argv[2] ?? program.name(),
    debug: Boolean(process.env.NOTATION_DEBUG),
  },
);

/**
 * Commander prints its own errors, and also throws after it prints the help
 * or the version.
 */
async function withUsageErrors(
  run: () => Promise<unknown>,
): Promise<ExitCode | void> {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof CommanderError)) throw error;
    return error.exitCode === 0 ? ExitCode.Ok : ExitCode.Unchanged;
  }
}
