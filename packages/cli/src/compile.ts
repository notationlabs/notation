import path from "node:path";
import {
  rolldown,
  watch as rolldownWatch,
  type InputOptions,
  type OutputOptions,
} from "rolldown";
import {
  functionBuildOptions,
  infraEntry,
  infraEntryPlugin,
  infraPlugin,
  infraWatchExclude,
  ModuleAnalyses,
  runtimeEntry,
  runtimePlugin,
  type DeclarationModule,
} from "@notation/build";
import {
  filePaths,
  projectRoot,
  toProjectRoot,
  type Build,
} from "@notation/core";
import { buildProblem } from "./build-problem";
import { printProblem } from "./print-problem";
import { defaultLogger, type Logger } from "./logger";

export type { DeclarationModule };

export type CompileOptions = {
  watch?: boolean;
  logger?: Logger;
  /** Called in watch mode with each source file that changes. */
  onChange?: (file: string) => void;
};

/**
 * Compiles the infra entry, then bundles each declaration module that the
 * infra build found. In watch mode, each infra rebuild that changes that set
 * of modules restarts the runtime bundles. Returns a function that stops
 * watching.
 */
export async function compile(
  { entryPoint, files }: Build,
  opts: CompileOptions = {},
): Promise<() => Promise<void>> {
  const watch = opts.watch ?? false;
  const logger = opts.logger ?? defaultLogger;
  const analyses = new ModuleAnalyses({ files });

  logger.info(`${watch ? "Watching" : "Compiling"} infrastructure`, entryPoint);

  if (!watch) {
    try {
      const { modules } = await compileInfra(entryPoint, { analyses });
      logger.info("Compiling runtime modules");
      await compileRuntimeModules(modules, { analyses });
    } catch (error) {
      throw buildProblem(error);
    }
    return async () => {};
  }

  const showProblem = (error: unknown) =>
    printProblem(buildProblem(error), logger);

  let modules: DeclarationModule[] | undefined;
  let disposeRuntime = async () => {};
  let updating = Promise.resolve();

  // Updates run one at a time, so two rebuilds never close the same
  // watcher.
  const update = (found: DeclarationModule[]) => {
    updating = updating.then(async () => {
      try {
        if (modules && sameModules(found, modules)) return;
        if (!modules) logger.info("Watching runtime modules");
        await disposeRuntime();
        disposeRuntime = async () => {};
        disposeRuntime = await compileRuntimeModules(found, {
          analyses,
          watch: true,
          onError: showProblem,
          onChange: opts.onChange,
        });
        // Set only after a successful start, so that a failed start is
        // retried on the next rebuild with the same modules.
        modules = found;
      } catch (error) {
        logger.error(error);
      }
    });
  };

  // Deploys need a successful build, so watch waits until the first one.
  const infra = await compileInfra(entryPoint, {
    watch,
    analyses,
    onDeclarationModules: update,
    onChange: opts.onChange,
    onBuildFailed: (error) => {
      showProblem(error);
      if (modules) return;
      logger.info("Watch deploys as soon as the build works.");
    },
  });
  await updating;
  return async () => {
    await infra.close();
    await updating;
    await disposeRuntime();
  };
}

export type CompileInfraOptions = {
  watch?: boolean;
  /** Holds the kinds of the project's files. Defaults to the default globs. */
  analyses?: ModuleAnalyses;
  /**
   * Called after each build without errors, with the declaration modules in
   * the build. In watch mode this includes every rebuild.
   */
  onDeclarationModules?: (modules: DeclarationModule[]) => void;
  /** Called in watch mode for each build that fails. */
  onBuildFailed?: (error: unknown) => void;
  onChange?: (file: string) => void;
};

/** The output name of a file under `dist`, without the extension. */
const outputName = (file: string) =>
  toProjectRoot(file).replace(/\.[cm]?[jt]sx?$/, "");

const outputOptions: OutputOptions = {
  dir: filePaths.dist.dir(),
  format: "esm",
  entryFileNames: "[name].mjs",
  chunkFileNames: "chunks/[name]-[hash].mjs",
};

/**
 * Bundles the infra entry to `dist/`. The bundle also imports each runtime
 * file, by the kinds in `analyses`, that holds a declaration, after the
 * entry.
 * Each declaration module in the build is replaced by its stripped copy.
 * Returns the declaration modules, sorted by path, and a function that stops
 * watching. In watch mode, resolves after the first build without errors.
 */
export async function compileInfra(
  entryPoint: string,
  opts: CompileInfraOptions = {},
): Promise<{ modules: DeclarationModule[]; close: () => Promise<void> }> {
  const analyses = opts.analyses ?? new ModuleAnalyses();
  let found: DeclarationModule[] = [];
  const root = projectRoot();
  const input: InputOptions = {
    input: { [outputName(entryPoint)]: infraEntry },
    cwd: root,
    platform: "node",
    tsconfig: true,
    plugins: [
      infraEntryPlugin({ analyses, entryPoint }),
      infraPlugin({
        analyses,
        entryPoint,
        onDeclarationModules: (modules) => {
          found = modules;
        },
      }),
    ],
  };
  // With source maps, a resource's declaredAt names the user's source file
  // and line, not the bundle's.
  const output: OutputOptions = {
    ...outputOptions,
    dir: filePaths.dist.dir(),
    sourcemap: true,
  };

  if (!opts.watch) {
    const bundle = await rolldown(input);
    try {
      await bundle.write(output);
    } finally {
      await bundle.close();
    }
    opts.onDeclarationModules?.(found);
    return { modules: found, close: async () => {} };
  }

  const watcher = rolldownWatch({
    ...input,
    output,
    watch: {
      exclude: infraWatchExclude,
      // On Linux, Rolldown can scan a new directory before inotify starts
      // watching it. Debounce the directory event so the scan also finds
      // files written in that gap.
      watcher: { useDebounce: true },
    },
  });
  watcher.on("change", (file) => opts.onChange?.(file));
  const close = () => watcher.close();
  return new Promise((resolve) => {
    watcher.on("event", async (event) => {
      if (event.code === "BUNDLE_END") {
        await event.result.close();
        opts.onDeclarationModules?.(found);
        resolve({ modules: found, close });
      }
      if (event.code === "ERROR") {
        await event.result.close();
        opts.onBuildFailed?.(event.error);
      }
    });
  });
}

export type CompileRuntimeOptions = {
  /** Holds the kinds of the project's files. Defaults to the default globs. */
  analyses?: ModuleAnalyses;
  watch?: boolean;
  /** Called in watch mode for each runtime build that fails. */
  onError?: (error: unknown) => void;
  onChange?: (file: string) => void;
};

/**
 * Bundles each module that deploys a function into one file,
 * `dist/<module path>/index.mjs`. Returns a function that stops watching.
 */
export async function compileRuntimeModules(
  modules: DeclarationModule[],
  opts: CompileRuntimeOptions = {},
): Promise<() => Promise<void>> {
  const bundled = modules.filter((module) => module.entry);
  if (bundled.length === 0) return async () => {};
  const analyses = opts.analyses ?? new ModuleAnalyses();
  const distDir = filePaths.dist.dir();
  const configs = bundled.map((module) => {
    const { input, output } = functionBuildOptions(module.platform);
    return {
      input: {
        ...input,
        input: {
          [path
            .relative(distDir, filePaths.dist.runtime.index(module.path))
            .replace(/\.mjs$/, "")]: runtimeEntry,
        },
        plugins: [input.plugins, runtimePlugin({ analyses, module })],
      } satisfies InputOptions,
      output: {
        ...outputOptions,
        ...output,
        dir: distDir,
      } satisfies OutputOptions,
    };
  });

  if (!opts.watch) {
    // Waits for every build to settle before failing, so that no build is
    // still writing to dist when the caller handles the error.
    const results = await Promise.allSettled(
      configs.map(async ({ input, output }) => {
        const bundle = await rolldown(input);
        try {
          await bundle.write(output);
        } finally {
          await bundle.close();
        }
      }),
    );
    const failed = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failed) {
      throw failed.reason;
    }
    return async () => {};
  }

  const watcher = rolldownWatch(
    configs.map(({ input, output }) => ({ ...input, output })),
  );
  watcher.on("change", (file) => opts.onChange?.(file));
  await new Promise<void>((resolve) => {
    watcher.on("event", async (event) => {
      if (event.code === "BUNDLE_END") await event.result.close();
      if (event.code === "ERROR") {
        await event.result.close();
        opts.onError?.(event.error);
      }
      if (event.code === "END") resolve();
    });
  });
  return () => watcher.close();
}

function sameModules(a: DeclarationModule[], b: DeclarationModule[]) {
  return JSON.stringify(a) === JSON.stringify(b);
}
