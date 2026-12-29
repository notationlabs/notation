import {
  CredentialCheckError,
  prepareApp,
  resolveDeploymentId,
  toProjectRoot,
  type Deployment,
  type PreparedApp,
  type ProviderAccount,
} from "@notation/core";
import { CliError, withoutChanges } from "./cli-error";
import { compile } from "./compile";
import type { Logger } from "./logger";
import { openScreen, type Screen } from "./render/screen";
import { styler, type Style } from "./style";

const titles = {
  plan: "Planning",
  deploy: "Deploying",
  destroy: "Destroying",
} as const;

/**
 * Compiles and loads the app, and checks the login of each provider. Nothing
 * is created or changed, and an error from here says so.
 */
export async function loadApp(
  deployment: Deployment,
  command: keyof typeof titles,
  { logger, compiled, onStep }: LoadOptions,
): Promise<PreparedApp> {
  return withoutChanges(async () => {
    if (!compiled && !deployment.declare) {
      onStep?.(`Compiling ${toProjectRoot(deployment.entryPoint)}`);
      await compile(deployment, { logger: { ...logger, info: () => {} } });
    }
    onStep?.("Checking credentials");
    return prepareApp(deployment, command).catch(rethrowCredentialProblem);
  });
}

type LoadOptions = {
  logger: Logger;
  /** Whether the caller has already compiled the app. */
  compiled?: boolean;
  onStep?: (text: string) => void;
};

export function rethrowCredentialProblem(error: unknown): never {
  if (!(error instanceof CredentialCheckError)) throw error;
  throw new CliError(error.message, {
    details: ["Nothing was changed"],
    fix: error.fix,
    cause: error,
  });
}

/** The first lines of a command, with the account that it works on. */
export function headerLines(
  style: Style,
  command: keyof typeof titles,
  { deployment, accounts }: PreparedApp,
): string[] {
  return [
    style("bold", `${titles[command]} ${resolveDeploymentId(deployment)}`),
    ...accounts.map(accountLine),
    "",
  ];
}

export function accountLine({ name, account, region }: ProviderAccount) {
  return `${name} ${[account, region].filter(Boolean).join(", ")}`;
}

/**
 * Runs `work` with a screen that shows the current step, and closes the
 * screen when `work` settles.
 */
export async function withSteps<T>(
  work: (screen: Screen, onStep: (text: string) => void) => Promise<T>,
): Promise<T> {
  const screen = openScreen();
  const style = styler();
  let text: string | undefined;
  let frame = 0;
  const draw = () => {
    if (text === undefined) return;
    const spinner = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"[frame++ % 10]!;
    screen.draw([], `${style("cyan", spinner)} ${text}`);
  };
  const timer = setInterval(draw, 125);
  try {
    return await work(screen, (step) => {
      text = step;
      draw();
    });
  } finally {
    clearInterval(timer);
    screen.finish([]);
  }
}
