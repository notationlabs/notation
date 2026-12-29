#!/usr/bin/env node
import { InvalidArgumentError, Option, program } from "commander";
import { awsCredentials } from "./aws-credentials";
import { compile } from "./compile";
import { bloodState } from "./blood-state";
import { bloodDeployment } from "./blood";
import { deploy, parseOverrides } from "./deploy";
import { destroy } from "./destroy";
import { graph, buildFiles, bloodStateless, bloodGraph } from "./graph";
import { plan } from "./plan";
import { resolveOutputMode } from "./output";
import { defaultLogger } from "./logger";
import { runWithErrorHandling } from "./run-with-error-handling";
import { visualise } from "./visualise";
import { watch } from "./watch";
import { accessState, deployStateStore } from "./state";
import { bloodDashboard, dashboard } from "./dashboard";
import {
  NodeDurableRuntime,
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

const configOption = [
  "--config <path>",
  "config file to use (defaults to the nearest notation.config.ts)",
] as const;
const stageOption = [
  "--stage <stage>",
  "stage to deploy to (defaults to defaultStage in the config)",
] as const;
const jsonOption = [
  "--json",
  "print JSON (the default when stdout is not a terminal, outside CI)",
] as const;
const confirmTargetOption = [
  "--confirm-target <account/region>",
  "confirm that resources whose state has no AWS account and region are there, such as 123456789012/eu-west-2",
] as const;
const collect = (value: string, previous: string[] = []) => [
  ...previous,
  value,
];
const replaceOption = (hash: string) =>
  [
    `--replace <id${hash}>`,
    `replace the resource with this ID in state, as for a param that forces replacement (repeatable)`,
    collect,
  ] as const;
const credentialOption = (hash: string) =>
  [
    `--credential <id.credential${hash}=variable>`,
    "give deploy the value of a credential without rotate, from the environment variable (repeatable)",
    collect,
  ] as const;
const overrideLossProtectionOption = [
  "--override-loss-protection <id>",
  "replace a resource that --replace names, though its class refuses the replace (repeatable)",
  collect,
] as const;
const concurrencyOption = () =>
  new Option(
    "--concurrency <count>",
    "how many resources to change at once (defaults to 10)",
  ).argParser((value) => {
    const count = Number(value);
    if (!Number.isInteger(count) || count < 1) {
      throw new InvalidArgumentError("Give a whole number of at least 1.");
    }
    return count;
  });
const prettyOption = () =>
  new Option(
    "--pretty",
    "print pretty output (the default on a terminal or in CI)",
  ).conflicts("json");

program
  .command("compile")
  .option(...configOption)
  .description("Compile Notation App")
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
  .description("Start Notation Dashboard")
  .action(async (options) => {
    if (options.app !== undefined) {
      await bloodDashboard(options);
      return;
    }
    const project = await load(options);

    if (project.config.state === false) {
      throw new Error("Dashboard is unavailable with state: false.");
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
  .description("Deploy Notation App")
  .option(...jsonOption)
  .addOption(prettyOption())
  .option("--no-compile", "deploy the existing build without compiling")
  .option("--no-drift-detection", "skip drift detection")
  .option(...replaceOption("@hash"))
  .option(...overrideLossProtectionOption)
  .option(...credentialOption("@hash"))
  .option(...confirmTargetOption)
  .addOption(concurrencyOption())
  .action(async (options) => {
    const deployment = await loadDeployment(options);
    await deploy(deployment, {
      output: outputMode(options),
      compile: options.compile,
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
  .description("Manage the project's state store");

stateCommand
  .command("access", { hidden: true })
  .option(...configOption)
  .requiredOption("--app <name>")
  .requiredOption("--stage <stage>")
  .option("--url <origin>")
  .option("--store <name>")
  .option("--deploy")
  .action(accessState);

stateCommand
  .command("deploy")
  .description("Provision or upgrade the managed state store")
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

    const pretty = outputMode(options) === "pretty";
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
  .addOption(new Option("--blood-manifest").hideHelp())
  .option(...configOption)
  .option(...stageOption)
  .description("Destroy Notation App")
  .option(...confirmTargetOption)
  .option(...jsonOption)
  .addOption(prettyOption())
  .addOption(concurrencyOption())
  .action(async (options) => {
    const deployment = await loadDeployment(options);
    if (deployment.state === false) {
      throw new Error("Destroy is unavailable with state: false.");
    }
    await destroy(deployment, {
      output: outputMode(options),
      concurrency: options.concurrency,
      confirmTarget: options.confirmTarget,
    });
  });

program
  .command("graph")
  .addOption(new Option("--files").hideHelp())
  .addOption(
    new Option("--providers <mode>").choices(["plan", "apply"]).hideHelp(),
  )
  .addOption(new Option("--apply-stateless").hideHelp())
  .addOption(new Option("--blood-stateless").hideHelp())
  .addOption(new Option("--blood-manifest").hideHelp())
  .option("--no-compile", "read an existing build")
  .option(...configOption)
  .option(...stageOption)
  .description(
    "Print the resource graph as JSON, then read questions about params",
  )
  .action(async (options) => {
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
  .description("Plan Notation App")
  .option(
    "--json",
    "print the plan as JSON (the default when stdout is not a terminal, outside CI)",
  )
  .addOption(prettyOption())
  .option(...replaceOption("[@hash]"))
  .option(...overrideLossProtectionOption)
  .option(...credentialOption("[@hash]"))
  .option(...confirmTargetOption)
  .action(async (options) => {
    const deployment = await loadDeployment(options);
    if (deployment.state === false) {
      throw new Error("Plan is unavailable with state: false.");
    }
    await plan(deployment, {
      output: outputMode(options),
      confirmTarget: options.confirmTarget,
      overrides: parseOverrides(options),
      config: options.config,
      viaBlood: options.viaBlood,
    });
  });

program
  .command("viz")
  .option(...configOption)
  .option(...stageOption)
  .description("Visualise Notation App")
  .action(async (options) => {
    const project = await load(options);
    await visualise(resolveDeployment(project, { stage: options.stage }));
  });

program
  .command("watch")
  .addOption(new Option("--blood-cli <executable>").hideHelp())
  .option(...configOption)
  .option(...stageOption)
  .description("Watch Notation App")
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

// When neither flag is passed and stdout is not a terminal, the output is
// JSON. A CI system that does not set CI would otherwise log JSON with no
// explanation.
function outputMode(options: { json?: boolean; pretty?: boolean }) {
  const mode = resolveOutputMode(options);
  if (mode === "json" && !options.json) {
    process.stderr.write(
      "stdout is not a terminal, so the output is JSON. Pass --pretty for readable output.\n",
    );
  }
  return mode;
}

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
      throw new Error("A Blood manifest supplies its own config.");
    }
    return bloodDeployment(options.stage, options.bloodCli);
  }
  return resolveDeployment(await load(options), { stage: options.stage });
}

async function load(options: { config?: string }) {
  if (options.config !== undefined) setConfigFile(options.config);
  return loadProject();
}

process.exitCode = await runWithErrorHandling(
  () => program.parseAsync(process.argv),
  {
    logger: defaultLogger,
    command: process.argv[2] ?? program.name(),
    debug: Boolean(process.env.NOTATION_DEBUG),
  },
);
