import { createRequire } from "node:module";
import { beforeEach, describe, expect, it } from "vitest";
import {
  CognitoIdentityPool,
  CognitoIdentityPoolRoles,
} from "src/resources/cognito-identity";
import { refusal, useFakeAws } from "../fake-aws";

const require = createRequire(import.meta.url);
const { CognitoIdentityClient } = createRequire(
  require.resolve("@notation/blueprints-aws-cognito-identity"),
)("@aws-sdk/client-cognito-identity");

const IdentityPoolId = "us-west-2:1";
type Pool = Record<string, any>;
let pools: Map<string, Pool>;
let roles: Map<string, Record<string, any>>;
/** Runs after the fake made a change, such as to lose its answer. */
let afterWrite: () => void;

// Cognito answers with 400, also when the pool is missing.
const pool = (id: string) => {
  const found = pools.get(id);
  if (!found) throw refusal("ResourceNotFoundException");
  return found;
};
const defined = (input: object) =>
  Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
const byArn = (arn: string) => pool(arn.split("identitypool/")[1]!);

const aws = useFakeAws({
  client: CognitoIdentityClient,
  classes: [CognitoIdentityPool, CognitoIdentityPoolRoles],
  answers: {
    CreateIdentityPool(input) {
      const IdentityPoolId = `us-west-2:${pools.size + 1}`;
      pools.set(IdentityPoolId, { IdentityPoolTags: {}, ...defined(input) });
      afterWrite();
      return { IdentityPoolId };
    },
    DescribeIdentityPool: ({ IdentityPoolId }) => ({
      IdentityPoolId,
      ...pool(IdentityPoolId),
    }),
    // Resets what the request leaves out. The tags are documented to reset too,
    // although a test account kept them.
    UpdateIdentityPool({ IdentityPoolId, ...input }) {
      const { AllowClassicFlow, DeveloperProviderName } = pool(IdentityPoolId);
      pools.set(IdentityPoolId, {
        ...defined({
          AllowClassicFlow,
          DeveloperProviderName,
          IdentityPoolTags: {},
        }),
        ...defined(input),
      });
    },
    DeleteIdentityPool({ IdentityPoolId }) {
      pool(IdentityPoolId);
      pools.delete(IdentityPoolId);
    },
    TagResource: ({ ResourceArn, Tags }) =>
      void Object.assign(byArn(ResourceArn).IdentityPoolTags, Tags),
    UntagResource({ ResourceArn, TagKeys }) {
      for (const key of TagKeys)
        delete byArn(ResourceArn).IdentityPoolTags[key];
    },
    GetIdentityPoolRoles({ IdentityPoolId }) {
      pool(IdentityPoolId);
      return { IdentityPoolId, ...roles.get(IdentityPoolId) };
    },
    SetIdentityPoolRoles({ IdentityPoolId, Roles, RoleMappings }) {
      pool(IdentityPoolId);
      roles.set(IdentityPoolId, { Roles, RoleMappings });
      afterWrite();
    },
  },
});

const takeWrites = () => {
  const names = aws.writes();
  aws.calls = [];
  return names;
};

beforeEach(() => {
  pools = new Map();
  roles = new Map();
  afterWrite = () => {};
});

describe("CognitoIdentityPool", () => {
  const required = {
    IdentityPoolName: "shop",
    AllowUnauthenticatedIdentities: false,
  };
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new CognitoIdentityPool("pool", { config: { ...required, ...config } });
    });
  const live = () => pools.get(IdentityPoolId)!;
  const provider = {
    ProviderName: "cognito-idp.us-west-2.amazonaws.com/us-west-2_abc",
    ClientId: "client",
  };

  it("creates a pool, repairs drift and deletes it", async () => {
    const config = {
      SupportedLoginProviders: { "graph.facebook.com": "1" },
      CognitoIdentityProviders: [provider],
      Tags: { team: "shop" },
    };
    await deploy(config);
    await deploy(config);
    expect(takeWrites()).toEqual(["CreateIdentityPool"]);

    live().AllowUnauthenticatedIdentities = true;
    // Another provider would let other users in.
    live().SupportedLoginProviders["accounts.google.com"] = "2";
    live().IdentityPoolTags = { extra: "1" };
    await deploy(config);
    expect(live()).toMatchObject({ AllowUnauthenticatedIdentities: false });
    expect(live().SupportedLoginProviders).toEqual(
      config.SupportedLoginProviders,
    );
    expect(live().IdentityPoolTags).toEqual({ team: "shop" });

    await aws.destroy();
    expect(pools.size).toBe(0);
  });

  it("sends back the settings that config never had", async () => {
    await deploy();
    Object.assign(live(), {
      AllowClassicFlow: true,
      SamlProviderARNs: ["arn:saml"],
      DeveloperProviderName: "backend",
    });
    await deploy({ IdentityPoolName: "shops" });
    expect(live()).toMatchObject({
      IdentityPoolName: "shops",
      AllowClassicFlow: true,
      SamlProviderARNs: ["arn:saml"],
      DeveloperProviderName: "backend",
    });
  });

  it("keeps the tags when another setting changes", async () => {
    const Tags = { team: "shop", stage: "live" };
    await deploy({ Tags });
    await deploy({ Tags, IdentityPoolName: "shops" });
    expect(live().IdentityPoolTags).toEqual(Tags);
    await deploy({
      Tags: { team: "web", stage: "live" },
      AllowClassicFlow: true,
    });
    expect(live().IdentityPoolTags).toEqual({ team: "web", stage: "live" });
  });

  it("keeps the token check that someone else turned on", async () => {
    await deploy({ CognitoIdentityProviders: [provider] });
    live().CognitoIdentityProviders[0].ServerSideTokenCheck = true;
    await deploy({
      CognitoIdentityProviders: [provider, { ...provider, ClientId: "b" }],
    });
    expect(live().CognitoIdentityProviders).toMatchObject([
      { ClientId: "client", ServerSideTokenCheck: true },
      { ClientId: "b" },
    ]);
  });

  it("removes the settings that config no longer has", async () => {
    await deploy({
      AllowClassicFlow: true,
      SamlProviderARNs: ["arn:saml"],
      Tags: { team: "shop" },
    });
    await deploy();
    expect(live().AllowClassicFlow).toBe(false);
    expect(live().SamlProviderARNs).toBeUndefined();
    expect(live().IdentityPoolTags).toEqual({});
  });

  it("adds a developer name, but refuses to change or remove it", async () => {
    await deploy();
    await deploy({ DeveloperProviderName: "backend" });
    expect(live().DeveloperProviderName).toBe("backend");
    takeWrites();
    const message = "can't change or remove the DeveloperProviderName";
    await expect(deploy({ DeveloperProviderName: "b" })).rejects.toThrow(
      message,
    );
    await expect(deploy()).rejects.toThrow(message);
    expect(takeWrites()).toEqual([]);
  });

  it("refuses to replace a pool", () => {
    const config = { ...required, Tags: {} };
    expect(
      CognitoIdentityPool.rejectChange!(config, config, { replace: true }),
    ).toContain("permanently deletes the identities of its users");
  });

  it("doesn't take over the pool of an interrupted create", async () => {
    afterWrite = () => {
      throw refusal("InternalErrorException", 500);
    };
    await expect(deploy()).rejects.toThrow();
    await aws.destroy();
    expect(pools.size).toBe(1);
  });

  it("counts as gone when the pool is gone", async () => {
    await deploy();
    pools.clear();
    await aws.destroy();
  });
});

describe("CognitoIdentityPoolRoles", () => {
  const Roles = { authenticated: "arn:role" };
  const mapping = {
    "graph.facebook.com": {
      Type: "Token" as const,
      AmbiguousRoleResolution: "Deny" as const,
    },
  };
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new CognitoIdentityPoolRoles("roles", {
        config: { IdentityPoolId, Roles, ...config },
      });
    });

  beforeEach(() => {
    pools.set(IdentityPoolId, {});
  });

  it("sets roles, repairs drift and removes them", async () => {
    await deploy({ RoleMappings: mapping });
    await deploy({ RoleMappings: mapping });
    expect(takeWrites()).toEqual(["SetIdentityPoolRoles"]);

    roles.get(IdentityPoolId)!.Roles.unauthenticated = "arn:theirs";
    await deploy({ RoleMappings: mapping });
    expect(roles.get(IdentityPoolId)!.Roles).toEqual(Roles);

    await deploy();
    expect(roles.get(IdentityPoolId)).toEqual({ Roles, RoleMappings: {} });
    await aws.destroy();
    expect(roles.get(IdentityPoolId)).toEqual({ Roles: {}, RoleMappings: {} });
  });

  it("refuses a pool that has roles, and keeps them", async () => {
    roles.set(IdentityPoolId, { Roles: { authenticated: "arn:theirs" } });
    await expect(deploy()).rejects.toThrow("already has roles");
    await aws.destroy();
    expect(aws.writes()).toEqual([]);
  });

  it("doesn't take over the roles of an interrupted create", async () => {
    afterWrite = () => {
      throw refusal("InternalErrorException", 500);
    };
    await expect(deploy()).rejects.toThrow();
    afterWrite = () => {};
    await expect(deploy()).rejects.toThrow();
    expect(aws.writes()).toEqual(["SetIdentityPoolRoles"]);
  });

  it("refuses to move the roles to another pool", async () => {
    pools.set("us-west-2:2", {});
    await deploy();
    takeWrites();
    await expect(deploy({ IdentityPoolId: "us-west-2:2" })).rejects.toThrow(
      "its users get no new AWS credentials",
    );
    expect(takeWrites()).toEqual([]);
    expect(roles.get(IdentityPoolId)!.Roles).toEqual(Roles);
  });

  it("counts as gone when the pool is gone", async () => {
    await deploy();
    pools.clear();
    await aws.destroy();
  });

  it("refuses an empty set of roles", async () => {
    await expect(deploy({ Roles: {} })).rejects.toThrow(
      "Expected the role of authenticated or unauthenticated users",
    );
  });

  it("is removed before the pool", async () => {
    pools.clear();
    await aws.deploy(() => {
      const pool = new CognitoIdentityPool("pool", {
        config: {
          IdentityPoolName: "shop",
          AllowUnauthenticatedIdentities: false,
        },
      });
      new CognitoIdentityPoolRoles("roles", {
        config: { IdentityPoolId: pool.outputRef("IdentityPoolId"), Roles },
      });
    });
    takeWrites();
    await aws.destroy();
    expect(takeWrites()).toEqual([
      "SetIdentityPoolRoles",
      "DeleteIdentityPool",
    ]);
  });
});
