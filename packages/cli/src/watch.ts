import chokidar from "chokidar";
import { once } from "node:events";
import path from "node:path";
import { bundleInputFiles } from "@notation/build";
import {
  configPath,
  filePaths,
  resolveDeploymentId,
  toProjectRoot,
  type Deployment,
} from "@notation/core";
import { compile } from "./compile";
import { deployInChild } from "./deploy-child";
import { defaultLogger, type Logger } from "./logger";
import { openScreen, type Screen } from "./render/screen";
import { styler } from "./style";

const dotFilesRe = /(^|[\/\\])\../;
const nodeModulesRe = /[\/\\]node_modules[\/\\]/;

export type WatchOptions = {
  logger?: Logger;
  exit?: (code: number) => void;
  bloodCli?: string;
};

/**
 * Compiles the entry in watch mode and redeploys on each rebuild. Resolves
 * once the watchers are ready.
 *
 * `watch` uses the config it started with. When the config file changes,
 * `watch` waits for a running deploy to finish and then exits with code 1, so
 * the user restarts it with the new config.
 */
export async function watch(
  deployment: Deployment,
  { logger = defaultLogger, exit = process.exit, bloodCli }: WatchOptions = {},
) {
  const deploymentId = resolveDeploymentId(deployment);
  // The files that were saved since the last deploy started.
  let changed = new Set<string>();
  const onChange = (file: string) => changed.add(toProjectRoot(file));
  const closeCompile = await compile(deployment, {
    watch: true,
    logger: { ...logger, info: () => {} },
    onChange,
  });

  const watcher = chokidar.watch(filePaths.dist.dir(), {
    ignored: dotFilesRe,
    persistent: true,
  });
  const configWatcher = chokidar.watch(configPath(), {
    ignoreInitial: true,
  });
  // The files that the bundles read, from their inputs files. A bundle's
  // entry is usually in a package, which the infra build doesn't watch.
  const bundleWatcher = chokidar.watch([], { ignoreInitial: true });
  let bundleInputs = new Set<string>();

  watcher.on("all", debounceDeploy);
  configWatcher.on("all", stop);
  bundleWatcher.on("all", (_event, file) => {
    onChange(file);
    debounceDeploy();
  });
  watchBundleInputs();

  // A file in node_modules is not watched. A linked workspace package
  // resolves to its real path outside node_modules, so it is watched.
  function watchBundleInputs() {
    const files = new Set(
      bundleInputFiles().filter((file) => !nodeModulesRe.test(file)),
    );
    const added = [...files].filter((file) => !bundleInputs.has(file));
    const removed = [...bundleInputs].filter((file) => !files.has(file));
    if (added.length > 0) bundleWatcher.add(added);
    if (removed.length > 0) bundleWatcher.unwatch(removed);
    bundleInputs = files;
  }

  const idle = idleLine(`Watching ${deploymentId}, Ctrl-C to stop`);
  let isDeploying = false;
  let deployQueued = false;
  let stopping = false;
  let timeoutId: NodeJS.Timeout;
  const debounceTime = 500;

  function debounceDeploy() {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
    timeoutId = setTimeout(() => {
      triggerDeploy();
    }, debounceTime);
  }

  function triggerDeploy() {
    if (stopping) return;
    if (isDeploying) {
      deployQueued = true;
      return;
    }

    isDeploying = true;
    idle.close();
    const heading = headingFor([...changed]);
    changed = new Set();

    async function run() {
      try {
        // A fresh process per deploy: importing the rebuilt infra in this
        // long-lived process would leak a copy of the bundle every time.
        await deployInChild({ deployment, logger, bloodCli, heading });
      } catch (err) {
        logger.error(err);
      }
      // The deploy wrote the inputs files of the bundles that it built.
      watchBundleInputs();
      isDeploying = false;
      if (stopping) {
        await close();
      } else if (deployQueued) {
        deployQueued = false;
        triggerDeploy();
      } else {
        idle.open();
      }
    }

    void run().catch(logger.error);
  }

  function stop() {
    if (stopping) return;
    stopping = true;
    idle.close();
    clearTimeout(timeoutId);
    logger.error(
      `${path.basename(configPath())} changed. Restart watch to use the new config.`,
    );
    if (!isDeploying) void close();
  }

  async function close() {
    await Promise.all([
      watcher.close(),
      configWatcher.close(),
      bundleWatcher.close(),
      closeCompile(),
    ]);
    exit(1);
  }

  await Promise.all([once(watcher, "ready"), once(configWatcher, "ready")]);
}

/** The time and the files that changed, such as `12:20:31  infra/main.ts`. */
function headingFor(files: string[]): string {
  const style = styler();
  const time = new Date().toTimeString().slice(0, 8);
  const more = files.length > 3 ? ` and ${files.length - 3} more` : "";
  return [
    style("bold", time),
    ...(files.length > 0 ? [`${files.slice(0, 3).join(", ")}${more}`] : []),
  ].join("  ");
}

/** The last line between deploys. A log gets it only once. */
function idleLine(text: string) {
  let screen: Screen | undefined;
  let logged = false;
  return {
    open() {
      if (screen) return;
      const next = openScreen();
      if (next.live) {
        screen = next;
        screen.draw([], text);
      } else if (!logged) {
        logged = true;
        next.print(text);
      }
    },
    close() {
      screen?.finish([]);
      screen = undefined;
    },
  };
}
