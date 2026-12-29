#!/usr/bin/env node
import {
  CommanderError,
  InvalidArgumentError,
  Option,
  program,
} from "commander";
import { existsSync } from "node:fs";
import { version } from "../package.json";
import { awsCredentials } from "./aws-credentials";
import { CliError, ExitCode, withoutChanges } from "./cli-error";
import { compile } from "./compile";
import { bloodState } from "./blood-state";
import { bloodDeployment } from "./blood";
import { deploy, parseOverrides } from "./deploy";
import { destroy } from "./destroy";
import { graph, buildFiles, bloodStateless, bloodGraph } from "./graph";
import { plan } from "./plan";
import { resolveOutputMode } from "./output";
import { formatHelp, recoveryOptions } from "./help";
import { defaultLogger } from "./logger";
import { createCommand } from "./package-manager";
import { styler } from "./style";
import { runWithErrorHandling } from "./run-with-error-handling";
import { editDistance } from "./edit-distance";
import { status } from "./status";
import { visualise } from "./visualise";
import { watch } from "./watch";
import { accessState, deployStateStore } from "./state";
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
const confirmTargetOption = () =>
  new Option(
    "--confirm-target <account/region>",
    "Confirm the AWS account and region of resources whose state doesn't say, such as 123456789012/eu-west-2",
  ).helpGroup(recoveryOptions);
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
  .showSuggestionAfterError(false)
  .configureOutput({
    outputError: (text, write) => {
      // `withUsageErrors` prints this one.
      if (/unknown command/.test(text)) return;
      write(
        `${styler(process.stderr)("red", "✗")} ${text.replace(/^error: /, "")}`,
      );
    },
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

program.command("aws-credentials", { hidden: true }).action(awsCredentials);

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
  .addOption(new Option("--blood-cli <executable>").hideHelp())
  .addOption(new Option("--blood-manifest").hideHelp())
  .addOption(new Option("--via-blood").hideHelp())
  .option(...configOption)
  .option(...stageOption)
  .summary("Create or update your app")
  .description("Create or update your app. Asks first if data would be lost.")
  .option(
    "--approve <code>",
    "Approve the data loss that an earlier deploy listed",
  )
  .option("--yes", "Approve any data loss, for scripts that run unattended")
  .option(...jsonOption)
  .addOption(prettyOption())
  .option("--verbose", "Also print the resources that don't change")
  .option("--no-compile", "Deploy the existing build")
  .option(
    "--no-drift-detection",
    "Don't check for changes made outside Notation",
  )
  .addOption(replaceOption("@hash"))
  .addOption(overrideLossProtectionOption())
  .addOption(credentialOption("@hash"))
  .addOption(confirmTargetOption())
  .addOption(concurrencyOption())
  .action(async (options) => {
    const deployment = await loadDeployment(options);
    await deploy(deployment, {
      output: resolveOutputMode(options),
      compile: options.compile,
      yes: options.yes,
      approve: options.approve,
      verbose: options.verbose,
      driftDetection: options.driftDetection,
      concurrency: options.concurrency,
      confirmTarget: options.confirmTarget,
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
  .command("access", { hidden: true })
  .option(...configOption)
  .requiredOption("--app <name>")
  .requiredOption("--stage <stage>")
  .option("--url <origin>")
  .option("--store <name>")
  .option("--deploy")
  .option("--find")
  .action(accessState);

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
  .option(
    "--approve <code>",
    "Approve the list that an earlier destroy printed",
  )
  .option("--yes", "Destroy without asking, for scripts that run unattended")
  .addOption(new Option("--blood-manifest").hideHelp())
  .addOption(new Option("--via-blood").hideHelp())
  .option(...configOption)
  .option(...stageOption)
  .summary("Delete your app")
  .description("Delete your app. Lists everything and asks first.")
  .addOption(confirmTargetOption())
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
      confirmTarget: options.confirmTarget,
      yes: options.yes,
      approve: options.approve,
      config: options.config,
      viaBlood: options.viaBlood,
    });
  });

program
  .command("graph", { hidden: true })
  .addOption(new Option("--files").hideHelp())
  .addOption(new Option("--blood-accounts <providers>").hideHelp())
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
    if (options.bloodAccounts) {
      const { bloodAccounts } = await import("./blood-accounts");
      await bloodAccounts(JSON.parse(options.bloodAccounts));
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
  .addOption(confirmTargetOption())
  .action(async (options) => {
    const deployment = await loadDeployment(options);
    if (deployment.state === false) {
      throw new CliError("Plan is unavailable with state: false");
    }
    await plan(deployment, {
      output: resolveOutputMode(options),
      confirmTarget: options.confirmTarget,
      overrides: parseOverrides(options),
      config: options.config,
      viaBlood: options.viaBlood,
    });
  });

program
  .command("status")
  .option(...configOption)
  .option(...stageOption)
  .description("See what is deployed")
  .option(...jsonOption)
  .addOption(prettyOption())
  .action(async (options) => {
    const { deployment, store } = await projectStore(options);
    await status(
      { ...deployment, state: store },
      { output: resolveOutputMode(options) },
    );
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
  bloodCli?: string;
  stage?: string;
  config?: string;
}) {
  if (options.bloodManifest) {
    if (options.config) {
      throw new CliError("A Blood manifest supplies its own config");
    }
    return withoutChanges(() =>
      bloodDeployment(options.stage, options.bloodCli),
    );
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
    if (error.code === "commander.unknownCommand") {
      const name = error.message.match(/'(.*)'/)?.[1] ?? "";
      const closest = closestCommand(name);
      throw new CliError(`There is no command “${name}”`, {
        fix: closest
          ? { text: "Did you mean:", command: `notation ${closest}` }
          : { text: "To see the commands, run:", command: "notation --help" },
      });
    }
    return error.exitCode === 0 ? ExitCode.Ok : ExitCode.Unchanged;
  }
}

/** The command that `name` could be a typing mistake for. */
function closestCommand(name: string): string | undefined {
  const mistakes = Math.max(1, Math.floor(name.length / 3));
  return program.commands
    .flatMap((command) => [
      { typed: command.name(), full: command.name() },
      ...command.commands.map((child) => ({
        typed: child.name(),
        full: `${command.name()} ${child.name()}`,
      })),
    ])
    .filter(
      ({ full }) => (process.argv[2] === "state") === full.startsWith("state "),
    )
    .map(({ typed, full }) => ({ full, distance: editDistance(name, typed) }))
    .filter(({ distance }) => distance <= mistakes)
    .sort((a, b) => a.distance - b.distance)[0]?.full;
}
