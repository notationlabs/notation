import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resource, stateless } from "@notation/resource";
import { string } from "valibot";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readOnlyToken } from "test/state-token";
import * as registry from "src/provisioner/resource-registry";
import {
  checkStoreCredentials,
  reviewApp,
  CredentialCheckError,
  deployApp,
  deployStatelessApp,
  destroyApp,
  planApp,
  prepareApp,
} from "src/provisioner";

const aws = "@notation/aws/resources";
const cloudflare = "@notation/cloudflare/resources";
const identity = { name: "AWS", account: "123456789012", region: "eu-west-2" };
const cfIdentity = { name: "Cloudflare", account: "acc" };
const check = vi.fn(async (provider: string) =>
  provider === aws ? identity : cfIdentity,
);
const create = vi.fn(async () => undefined);
const Queue = resource({
  deletes: false,
  type: "test/aws/Queue",
  provider: aws,
})
  .defineSchema({})
  .defineOperations({ create, delete: async () => undefined });
const Route = resource<{
  Key: { Url: string };
  CreateParams: {};
  UpdateParams: {};
  ReadResult: {};
}>({ deletes: false, type: "test/cloudflare/Route", provider: cloudflare })
  .defineSchema({
    Url: {
      primaryKey: true,
      propertyType: "computed",
      presence: "required",
      value: string(),
    },
  } as const)
  .defineOperations({
    create: async () => ({ Url: "https://store.example.com" }),
    delete: async () => undefined,
  });
const deployRoute = vi.fn(async () => ({ Url: "https://store.example.com" }));
const Endpoint = stateless(Route, { config: [], deploy: deployRoute });
const read = vi.fn(async () => undefined);
const store = {
  name: "store",
  token: readOnlyToken("token"),
  declare: vi.fn(() => ({
    url: new Endpoint("endpoint", {}).outputRef("Url"),
    read,
  })),
};

const deployment = {
  app: "orders",
  stage: "dev",
  files: {},
  entryPoint: "",
  declare: vi.fn(async () => {
    new Queue("a");
    new Queue("b");
  }),
};
const options = {
  executionId: "run",
  databasePath: ":memory:",
  emit: () => {},
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(registry, "projectProvider").mockImplementation(
    async (provider) => ({
      providerCredentials: () => provider,
      checkCredentials: check,
    }),
  );
  vi.spyOn(registry, "projectAwsSession").mockResolvedValue({
    region: () => "eu-west-2",
    accountId: async () => "123456789012",
  });
});

afterEach(() => vi.restoreAllMocks());

it.each(["plan", "deploy", "destroy"] as const)(
  "loads and checks the app once for %s",
  async (command) => {
    const prepared = await prepareApp(deployment, command);
    expect(prepared.accounts).toEqual([identity]);
    expect(create).not.toHaveBeenCalled();
    const run = { ...options, deployment: prepared };
    if (command === "plan") {
      const plan = await planApp(run);
      expect(plan.nodes.map((node) => node.id)).toEqual([
        "aws:queue:a",
        "aws:queue:b",
      ]);
    } else if (command === "deploy") {
      await deployApp(run);
      expect(create).toHaveBeenCalledTimes(2);
    } else {
      await destroyApp(run);
    }
    expect(deployment.declare).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledExactlyOnceWith(aws);
  },
);

it("checks the login of an optional service once, with its package", async () => {
  const Connection = resource({
    type: "test/extra/Connection",
    provider: `${aws}/extra`,
    deletes: false,
  })
    .defineSchema({})
    .defineOperations({ create: async () => {}, delete: async () => {} });
  const declare = async () => {
    new Queue("a");
    new Connection("b");
  };
  const prepared = await prepareApp({ ...deployment, declare }, "deploy");
  expect(prepared.accounts).toEqual([identity]);
  expect(check).toHaveBeenCalledExactlyOnceWith(aws);
});

it("reuses the stateless resources after checking the login", async () => {
  const declare = vi.fn(async () => {
    new Endpoint("endpoint", {});
  });
  const prepared = await prepareApp(
    { ...deployment, state: false, declare },
    "deploy",
  );
  expect(deployRoute).not.toHaveBeenCalled();
  await deployStatelessApp({ deployment: prepared, emit: options.emit });
  expect(deployRoute).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledExactlyOnceWith(cloudflare);
  expect(declare).toHaveBeenCalledTimes(1);
});

it("checks the store provider even when the app only declares AWS resources", async () => {
  const prepared = await prepareApp({ ...deployment, state: store }, "deploy");
  expect(prepared.accounts).toEqual([identity, cfIdentity]);
  expect(prepared.resources.map((resource) => resource.id)).toEqual([
    "aws:queue:a",
    "aws:queue:b",
  ]);
  expect(read).not.toHaveBeenCalled();
  expect(deployRoute).not.toHaveBeenCalled();
});

it("checks a shared provider once across the app and its unpinned store", async () => {
  const declare = async () => {
    new Route("app");
  };
  const prepared = await prepareApp(
    { ...deployment, state: store, declare },
    "deploy",
  );
  expect(prepared.accounts).toEqual([cfIdentity]);
  expect(check).toHaveBeenCalledExactlyOnceWith(cloudflare);
});

it("only checks a pinned store provider for explicit state deployment", async () => {
  const state = { ...store, url: "https://store.example.com" };
  await prepareApp({ ...deployment, state }, "deploy");
  expect(store.declare).not.toHaveBeenCalled();
  expect(check).toHaveBeenCalledExactlyOnceWith(aws);
  expect(await checkStoreCredentials(deployment, state)).toEqual([cfIdentity]);
  expect(read).not.toHaveBeenCalled();
  expect(deployRoute).not.toHaveBeenCalled();
});

it("rejects a graph prepared for destroy before deploy can use it", async () => {
  const prepared = await prepareApp(deployment, "destroy");
  await expect(deployApp({ ...options, deployment: prepared })).rejects.toThrow(
    "prepared for destroy",
  );
  expect(create).not.toHaveBeenCalled();
});

it("stops before opening SQLite, reading a store or changing a resource", async () => {
  const problem = {
    message: "No AWS credentials found",
    fix: { text: "Sign in", command: "aws login" },
  };
  vi.mocked(registry.projectProvider).mockResolvedValue({
    providerCredentials: () => ({}),
    checkCredentials: async () => problem,
  });
  const directory = await mkdtemp(join(tmpdir(), "notation-check-"));
  try {
    const databasePath = join(directory, "test.db");
    const result = deployApp({ ...options, deployment, databasePath });
    await expect(result).rejects.toBeInstanceOf(CredentialCheckError);
    await expect(result).rejects.toMatchObject({
      ...problem,
      changed: false,
      provider: aws,
    });
    expect(existsSync(databasePath)).toBe(false);
    await expect(
      prepareApp({ ...deployment, state: store }, "deploy"),
    ).rejects.toMatchObject(problem);
    expect(read).not.toHaveBeenCalled();
    expect(deployRoute).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("includes the account of a provider only found in state and checks it once", async () => {
  const providerRegistry = registry.createResourceRegistry([Route]);
  vi.spyOn(registry, "loadPlanProviderRegistry").mockResolvedValue(
    providerRegistry,
  );
  vi.spyOn(registry, "loadStateProviderRegistry").mockImplementation(
    async function* () {
      return providerRegistry;
    },
  );
  const prepared = await prepareApp(deployment, "destroy");
  const run = { ...options, deployment: prepared };
  const { approval } = await reviewApp(run);
  expect(prepared.accounts).toEqual([identity, cfIdentity]);
  await destroyApp({ ...run, approval });
  expect(check.mock.calls).toEqual([[aws], [cloudflare]]);
});
