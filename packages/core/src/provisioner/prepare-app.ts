import { collectResourceGraph, type BaseResource } from "@notation/resource";
import type { ManagedStateStore } from "src/config/config";
import type { Deployment, DeploymentIdentity } from "src/config/deployment";
import { getResourceGraph } from "src/orchestrator/graph";
import { projectProvider, type ResourceRegistry } from "./resource-registry";

export type ProviderAccount = {
  name: string;
  account: string;
  region?: string;
  as?: string;
};

export type CredentialProblem = {
  message: string;
  fix: { text: string; command: string };
};

export class CredentialCheckError extends Error {
  readonly changed = false;
  readonly fix: CredentialProblem["fix"];

  constructor(
    readonly provider: string,
    problem: CredentialProblem,
  ) {
    super(problem.message);
    this.name = "CredentialCheckError";
    this.fix = problem.fix;
  }
}

type Command = "plan" | "deploy" | "destroy";

export type PreparedApp = {
  deployment: Deployment;
  command: Command;
  resources: BaseResource[];
  accounts: ProviderAccount[];
};

/** What a provider package exports if its resources need a login. */
type Provider = {
  providerCredentials?(): unknown;
  checkCredentials?(
    credentials: unknown,
  ): Promise<ProviderAccount | CredentialProblem>;
};

/**
 * The package that checks the login of a resource. An optional service, such as
 * `@notation/aws/resources/ecr`, has the login of the package it belongs to.
 */
function loginPackage({ provider }: { provider: string }): string {
  return provider.replace(/^(@notation\/[^/]+\/resources)\/.+$/, "$1");
}

// State can be the only place a provider is named. Keep track of the
// packages already checked for this preparation, including the store.
const checkedProviders = new WeakMap<ProviderAccount[], Set<string>>();

export async function checkStateAccounts(
  accounts: ProviderAccount[],
  resources: BaseResource[],
  registry: ResourceRegistry,
) {
  const checked =
    checkedProviders.get(accounts) ?? new Set(resources.map(loginPackage));
  const missing = new Set(
    [...registry.values()]
      .map(loginPackage)
      .filter((provider) => !checked.has(provider)),
  );
  if (!missing.size) return;
  accounts.push(...(await checkProviders(missing)));
  for (const name of missing) checked.add(name);
  checkedProviders.set(accounts, checked);
}

/** Checks each provider in turn, in the order of their names. */
export async function checkProviders(names: Set<string>) {
  const accounts: ProviderAccount[] = [];
  for (const name of [...names].sort()) {
    // The app declares its resources without this package, so a package that
    // can't be loaded here doesn't stop the run.
    const provider: Provider | undefined = await projectProvider(name).catch(
      () => undefined,
    );
    // Local resources and credential sources have no cloud account to check.
    if (!provider?.checkCredentials) continue;
    const result = await provider.checkCredentials(
      provider.providerCredentials?.(),
    );
    if ("fix" in result) throw new CredentialCheckError(name, result);
    accounts.push(result);
  }
  return accounts;
}

async function storeProviders(
  { app, stage }: DeploymentIdentity,
  store: ManagedStateStore,
) {
  const graph = await collectResourceGraph(() => store.declare({ app }), {
    mode: "stateless",
    scope: { app, stage },
    declarationChecks: false,
  });
  return new Set(graph.resources.map(loginPackage));
}

/** Checks the providers for an explicit `notation state deploy` before reading or creating the store. */
export async function checkStoreCredentials(
  deployment: DeploymentIdentity,
  store: ManagedStateStore,
) {
  return checkProviders(await storeProviders(deployment, store));
}

/**
 * Loads the compiled app and checks its providers before opening state.
 * Pass the result as `deployment` to the matching workflow for this run.
 */
export async function prepareApp(
  input: Deployment | PreparedApp,
  command: Command,
): Promise<PreparedApp> {
  if ("resources" in input) {
    if (input.command !== command) {
      throw new Error(`Cannot ${command} an app prepared for ${input.command}`);
    }
    return input;
  }

  const { app, stage, state, entryPoint, declare } = input;
  if (state === false && command === "destroy") {
    throw new Error(
      "Destroy requires stored resource IDs and is unavailable with state: false.",
    );
  }
  if (state === false && command === "plan") {
    throw new Error("Plan is unavailable with state: false.");
  }
  const { resources } = await getResourceGraph(
    declare ?? entryPoint,
    { app, stage },
    command === "destroy"
      ? { declarationChecks: false }
      : state === false
        ? { mode: "stateless" }
        : {},
  );
  // A pinned store only needs its state token. An unpinned store also
  // needs the provider login to look for its endpoint or create it.
  const providers = new Set(resources.map(loginPackage));
  if (
    command !== "destroy" &&
    typeof state === "object" &&
    "declare" in state &&
    !state.url
  ) {
    for (const provider of await storeProviders(input, state)) {
      providers.add(provider);
    }
  }
  const accounts = await checkProviders(providers);
  checkedProviders.set(accounts, providers);
  return { deployment: input, command, resources, accounts };
}
