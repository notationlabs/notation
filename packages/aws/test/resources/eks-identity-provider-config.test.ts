import { afterEach, beforeEach, expect, it } from "vitest";
import { EKSIdentityProviderConfig } from "src/resources/eks";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

let provider: Record<string, any> | undefined;
/** The states that the next reads return before `ACTIVE`. */
let states: string[];
let result: object;
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const live = () => {
  if (!provider) throw awsError("ResourceNotFoundException", "", 404);
  return provider;
};
const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const busy = () => awsError("ResourceInUseException", "Cluster is busy", 409);

beforeEach(() => {
  provider = undefined;
  states = [];
  result = { status: "Successful" };
  failures = {};
  fake = fakeDeploys(
    sdkClient("eks", "EKSClient"),
    [EKSIdentityProviderConfig],
    {
      AssociateIdentityProviderConfig({ oidc, tags }) {
        failing("AssociateIdentityProviderConfig");
        provider = { ...oidc, tags };
        states = ["CREATING", "CREATING"];
        return { update: { id: "add" } };
      },
      DescribeIdentityProviderConfig({ identityProviderConfig }) {
        expect(identityProviderConfig).toEqual({ name: "sso", type: "oidc" });
        const status = states.shift() ?? "ACTIVE";
        if (status === "GONE") provider = undefined;
        return {
          identityProviderConfig: {
            oidc: {
              ...live(),
              status,
              identityProviderConfigArn: "arn:aws:eks:::idp/sso",
            },
          },
        };
      },
      DescribeUpdate: ({ updateId }) => ({
        update: {
          id: updateId,
          type: updateId,
          ...(states.includes("CREATING") ? { status: "InProgress" } : result),
        },
      }),
      DisassociateIdentityProviderConfig() {
        live();
        failing("DisassociateIdentityProviderConfig");
        states = ["ACTIVE", "DELETING", "GONE"];
        return { update: { id: "remove" } };
      },
      TagResource({ tags }) {
        live().tags = { ...live().tags, ...tags };
      },
      UntagResource({ tagKeys }) {
        for (const name of tagKeys) delete live().tags[name];
      },
    },
  );
});

afterEach(() => fake.restore());

type Config = NonNullable<
  ConstructorParameters<typeof EKSIdentityProviderConfig>[1]
>["config"];
const base = {
  ClusterName: "shop",
  IdentityProviderConfigName: "sso",
  IssuerUrl: "https://sso.example.com",
  ClientId: "kubernetes",
  UsernameClaim: "email",
  RequiredClaims: { team: "shop" },
} satisfies Config;
const deploy = (config: Config = base) =>
  fake.deploy(() => {
    new EKSIdentityProviderConfig("sso", { config });
  });
const calls = () => fake.takeWrites().map(([call]) => call);

it("adds a provider once, and changes only its tags", async () => {
  await deploy();
  expect(fake.takeWrites()).toEqual([
    [
      "AssociateIdentityProviderConfig",
      expect.objectContaining({
        clusterName: "shop",
        oidc: {
          identityProviderConfigName: "sso",
          issuerUrl: base.IssuerUrl,
          clientId: "kubernetes",
          usernameClaim: "email",
          requiredClaims: { team: "shop" },
        },
      }),
    ],
  ]);
  await deploy();
  expect(calls()).toEqual([]);
  await deploy({ ...base, Tags: { team: "shop" } });
  await deploy();
  expect(provider!.tags).toEqual({});
  expect(calls()).toEqual(["TagResource", "UntagResource"]);
  await expect(deploy({ ...base, ClientId: "other" })).rejects.toThrow(
    "can't change ClientId",
  );
  await fake.destroy();
  expect(provider).toBeUndefined();
  expect(calls()).toEqual(["DisassociateIdentityProviderConfig"]);
});

it("says why EKS didn't add a provider, and then adds it", async () => {
  const deployed = deploy();
  while (!provider) await new Promise((resolve) => setImmediate(resolve));
  states = [];
  provider = undefined;
  result = {
    status: "Failed",
    errors: [{ errorCode: "Unknown", errorMessage: "No such issuer" }],
  };
  await expect(deployed).rejects.toThrow(/didn't add.*No such issuer/);
  result = { status: "Successful" };
  await deploy();
  expect(provider).toBeDefined();
  expect(calls()).toHaveLength(2);
});

it("waits while the cluster makes another update", async () => {
  failures = {
    AssociateIdentityProviderConfig: [busy(), busy()],
    DisassociateIdentityProviderConfig: [busy()],
  };
  await deploy();
  await fake.destroy();
  expect(provider).toBeUndefined();
});

it("records nothing when EKS stays busy", async () => {
  failures.AssociateIdentityProviderConfig = Array.from({ length: 40 }, busy);
  await expect(deploy()).rejects.toThrow("Cluster is busy");
  expect(await fake.runtime.state.values()).toEqual([]);
}, 20_000);

it("doesn't take over or delete the provider of someone else", async () => {
  provider = { identityProviderConfigName: "sso" };
  await expect(deploy()).rejects.toThrow("Refusing to take over");
  await fake.destroy();
  expect(provider).toBeDefined();
  expect(calls()).toEqual([]);
});

it("reports a provider that EKS didn't remove", async () => {
  await deploy();
  result = { status: "Failed", errors: [] };
  await expect(fake.destroy()).rejects.toThrow("didn't remove");
  states = [];
  result = { status: "Successful" };
  await fake.destroy();
  expect(provider).toBeUndefined();
});

it.each(["http://sso.example.com", "https://sso.example.com/?a=1"])(
  "refuses the issuer %s",
  async (IssuerUrl) => {
    await expect(deploy({ ...base, IssuerUrl })).rejects.toThrow("IssuerUrl");
    expect(calls()).toEqual([]);
  },
);
