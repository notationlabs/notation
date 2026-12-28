import * as v from "valibot";
import {
  credentialSourceResource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  resource,
  type BaseResource,
} from "../helpers/resources";
import { isCreatingRecord } from "@notation/state";
import { clearSecretValues } from "@notation/utils";
import { beforeEach, describe, expect, it } from "vitest";
import { clearHeldCredentials } from "../../src/credentials";
import { createPlan } from "../../src/planner";
import { instanceHash } from "../../src/overrides";
import {
  UnobtainableCredentialError,
  credentialVariable,
  unobtainableCredentialMessage,
} from "../../src/unobtainable-credential";
import { createRuntime } from "../helpers/in-memory-runtime";

type Runtime = ReturnType<typeof createRuntime>;

type TokenSchema = {
  Key: { id: string };
  CreateParams: { scope: string };
  UpdateParams: {};
  ReadResult: {};
};

type SecretSchema = {
  Key: { name: string };
  CreateParams: { name: string; Value: string; label?: string };
  UpdateParams: { Value: string; label?: string };
  ReadResult: {};
};

/** What the fake provider holds, across deploys. */
type Provider = {
  tokens: Map<string, string>;
  secrets: Map<string, string>;
  calls: string[];
  /** The state that the last rotate received. */
  rotateState?: unknown;
  /** The state that the last update of a secret received. */
  updateState?: unknown;
  failSecret?: string;
  /** Makes each update of a secret throw after it has taken effect. */
  loseReply?: boolean;
};

function createProvider(): Provider {
  return { tokens: new Map(), secrets: new Map(), calls: [] };
}

function defineResources(
  provider: Provider,
  { rotate, rotateManually }: { rotate: boolean; rotateManually?: string },
) {
  let issued = 0;
  const issue = (id: string) => {
    issued += 1;
    const value = `token-value-${issued}`;
    provider.tokens.set(id, value);
    return value;
  };

  const Token = resource<TokenSchema>({
    type: rotate ? "test/credentials/RotatableToken" : "test/credentials/Token",
    deletes: false,
    provider: "test",
  })
    .defineSchema({
      scope: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: v.string(),
      },
      id: {
        propertyType: "computed",
        presence: "required",
        primaryKey: true,
        value: v.string(),
      },
      Value: { propertyType: "credential", value: v.string() },
    } as const)
    .defineOperations({
      create: async () => {
        const id = `token-${provider.tokens.size + provider.calls.length}`;
        provider.calls.push(`create ${id}`);
        return { id, Value: issue(id) };
      },
      ...(rotate
        ? {
            rotate: {
              Value: async (key, state) => {
                provider.rotateState = state;
                provider.calls.push(`rotate ${key.id}`);
                return issue(key.id);
              },
            },
          }
        : {}),
      ...(rotateManually ? { rotateManually: { Value: rotateManually } } : {}),
      delete: async (key) => {
        provider.calls.push(`delete ${key.id}`);
        provider.tokens.delete(key.id);
      },
    });

  const Secret = resource<SecretSchema>({
    type: "test/credentials/Secret",
    deletes: false,
    provider: "test",
  })
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      Value: {
        propertyType: "param",
        presence: "required",
        sensitive: true,
        value: v.string(),
      },
      label: { propertyType: "param", presence: "optional", value: v.string() },
    } as const)
    .defineOperations({
      create: async (params) => {
        provider.calls.push(`create ${params.name}`);
        if (provider.failSecret === params.name) {
          throw new Error(`The store refused ${params.Value}`);
        }
        provider.secrets.set(params.name, params.Value);
      },
      update: async (key, patch, _params, state) => {
        provider.updateState = state;
        provider.calls.push(`update ${key.name}`);
        if (provider.failSecret === key.name) {
          throw new Error(`The store refused ${patch.Value}`);
        }
        if (patch.Value !== undefined) {
          provider.secrets.set(key.name, patch.Value);
        }
        if (provider.loseReply) throw new Error("lost reply");
      },
      delete: async (key) => {
        provider.calls.push(`delete ${key.name}`);
        provider.secrets.delete(key.name);
      },
    });

  return { Token, Secret };
}

type Declared = {
  scope?: string;
  secrets: (string | { name: string; label: string })[];
};

/**
 * Declares one token, and a secret for each name that takes the token's
 * credential. Each deploy declares its resources again, as a new process
 * does.
 */
function declare(
  types: ReturnType<typeof defineResources>,
  { scope = "read", secrets }: Declared,
): BaseResource[] {
  const token = new types.Token("token", { config: { scope } });
  return [
    token,
    ...secrets.map((secret) => {
      const config = typeof secret === "string" ? { name: secret } : secret;
      return new types.Secret(`secret:${config.name}`, {
        config: { ...config, Value: token.credentials.Value },
      });
    }),
  ];
}

beforeEach(() => {
  clearHeldCredentials();
  clearSecretValues();
});

describe("a credential", () => {
  it("is passed to the resource that takes it, and is not written to state or the journal", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: false });
    const runtime = createRuntime();

    await runtime.deploy("first", declare(types, { secrets: ["a"] }));

    expect(provider.secrets.get("a")).toBe("token-value-1");
    const token = await runtime.state.get("token");
    const version = (token!.output.Value as any).$credential.version;
    expect(version).toEqual(expect.any(String));
    expect(token!.output.Value).toEqual({
      $credential: { resource: "token", name: "Value", version },
    });
    expect((await runtime.state.get("secret:a"))!.params.Value).toEqual(
      token!.output.Value,
    );
    // The dump holds the journal and state: it has the marker.
    expect(runtime.dump()).toContain("$credential");
    expect(runtime.dump()).not.toContain("token-value-1");
    runtime.close();
  });

  it("is left alone by a deploy that changes nothing", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    provider.calls.length = 0;

    await runtime.nextProcess("second", declare(types, { secrets: ["a"] }));

    expect(provider.calls).toEqual([]);
    runtime.close();
  });

  it("updates the resources that take it when its resource is replaced", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: false });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a", "b"] }));

    await runtime.nextProcess(
      "second",
      declare(types, { scope: "write", secrets: ["a", "b"] }),
    );

    expect(provider.secrets.get("a")).toBe("token-value-2");
    expect(provider.secrets.get("b")).toBe("token-value-2");
    expect(runtime.dump()).not.toContain("token-value");
    runtime.close();
  });

  it("is removed from the error of the resource that takes it", async () => {
    const provider = createProvider();
    provider.failSecret = "a";
    const types = defineResources(provider, { rotate: false });
    const runtime = createRuntime();

    await expect(
      runtime.deploy("first", declare(types, { secrets: ["a"] })),
    ).rejects.toThrow("The store refused <hidden>");
    expect(runtime.dump()).not.toContain("token-value-1");
    runtime.close();
  });
});

describe("a resource that takes a credential in a later deploy", () => {
  it("gets a rotated value, and so does every resource that already takes it", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    provider.calls.length = 0;

    await runtime.nextProcess(
      "second",
      declare(types, { secrets: ["a", "b"] }),
    );

    expect(provider.calls[0]).toBe("rotate token-0");
    expect(provider.calls.slice(1).sort()).toEqual(["create b", "update a"]);
    expect(provider.rotateState).toEqual({ id: "token-0", scope: "read" });
    expect(provider.secrets.get("a")).toBe("token-value-2");
    expect(provider.secrets.get("b")).toBe("token-value-2");
    expect(provider.tokens.get("token-0")).toBe("token-value-2");
    expect(runtime.dump()).not.toContain("token-value");
    runtime.close();
  });

  it("fails without rotate, and names the flags that can give a value", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: false });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    provider.calls.length = 0;

    const error = await runtime
      .nextProcess("second", declare(types, { secrets: ["a", "b"] }))
      .catch((e: Error) => e);

    const record = await runtime.state.get("token");
    const hash = instanceHash(
      "credentials",
      declare(types, { secrets: [] })[0]!,
      record!,
    );
    expect((error as Error).message).toBe(
      [
        "`secret:b` is new, and takes `token.Value`. Notation does not store the value, and `test/credentials/Token` has no operation that issues another.",
        "",
        "  Issue a new value of `Value` at the provider of `test/credentials/Token`. Then set the environment variable `TOKEN_VALUE` to the value, and pass it:",
        `    notation deploy --credential token.Value@${hash}=TOKEN_VALUE`,
        "",
        "  Or replace `token`. Deploy deletes `token` and creates it again with a new value, so whatever exists only in the old `token` is lost:",
        `    notation deploy --replace token@${hash}`,
      ].join("\n"),
    );
    expect(provider.calls).toEqual([]);
    runtime.close();
  });

  it("does not say that the value is stored nowhere when state has no record of one", () => {
    const [first] = unobtainableCredentialMessage(
      [
        {
          consumer: "secret:b",
          producer: "token",
          producerType: "test/credentials/Token",
          name: "Value",
          reason: "no-version",
        },
      ],
      "notation deploy",
    ).split("\n");

    expect(first).toBe(
      "`secret:b` takes `token.Value`, and state has no record of a value for it. `test/credentials/Token` has no operation that issues one.",
    );
  });

  it("prints the class's rotateManually sentence above the --credential command", async () => {
    const types = defineResources(createProvider(), {
      rotate: false,
      rotateManually: "Generate a new value in the token's settings.",
    });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));

    const error = await runtime
      .nextProcess("second", declare(types, { secrets: ["a", "b"] }))
      .catch((e: Error) => e);

    expect((error as Error).message).toMatch(
      /\n  Generate a new value in the token's settings\. Then set the environment variable `TOKEN_VALUE` to the value, and pass it:\n    notation deploy --credential token\.Value@/,
    );
    runtime.close();
  });

  it("is planned as deploy does it", async () => {
    const provider = createProvider();
    const rotatable = defineResources(provider, { rotate: true });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(rotatable, { secrets: ["a"] }));

    const plan = await createPlan({
      app: "app",
      stage: "test",
      resources: declare(rotatable, { secrets: ["a", "b"] }),
      state: runtime.state,
    });

    const [token, a, b] = plan.nodes;
    expect(token).toMatchObject({ decision: "noop", rotates: ["Value"] });
    expect(a).toMatchObject({ decision: "update" });
    expect(b).toMatchObject({ decision: "create" });
    runtime.close();
  });

  it("fails the plan without rotate", async () => {
    const types = defineResources(createProvider(), { rotate: false });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));

    await expect(
      createPlan({
        app: "app",
        stage: "test",
        resources: declare(types, { secrets: ["a", "b"] }),
        state: runtime.state,
        deploymentId: "credentials",
      }),
    ).rejects.toThrow(
      /`secret:b` is new, and takes `token\.Value`\.[\s\S]*--credential token\.Value@[0-9a-f]{8}=TOKEN_VALUE[\s\S]*--replace token@[0-9a-f]{8}/,
    );
    runtime.close();
  });

  describe("when deploy cannot get several", () => {
    // Two tokens, each with a secret that takes its credential, and with
    // `added` secrets that take it as well.
    const declareTwo = (
      types: ReturnType<typeof defineResources>,
      added: string[],
    ): BaseResource[] =>
      ["token", "key"].flatMap((id) => {
        const token = new types.Token(id, { config: { scope: "read" } });
        return [
          token,
          ...[id, ...added].map(
            (name) =>
              new types.Secret(`secret:${id}:${name}`, {
                config: {
                  name: `${id}:${name}`,
                  Value: token.credentials.Value,
                },
              }),
          ),
        ];
      });

    it("fails the plan with each of them once", async () => {
      const types = defineResources(createProvider(), { rotate: false });
      const runtime = createRuntime();
      await runtime.deploy("first", declareTwo(types, []));

      const error = await createPlan({
        app: "app",
        stage: "test",
        resources: declareTwo(types, ["b", "c"]),
        state: runtime.state,
        deploymentId: "credentials",
      }).catch((e: Error) => e);

      expect(UnobtainableCredentialError.is(error)).toBe(true);
      expect(
        (error as UnobtainableCredentialError).credentials.map(
          ({ consumer, producer }) => `${consumer} ${producer}`,
        ),
      ).toEqual(["secret:token:b token", "secret:key:b key"]);
      const message = (error as Error).message;
      expect(message).toMatch(
        /^2 credentials need a new value before deploy can run\. Each is listed below with two flags\. Choose one flag for each\.\n\n`secret:token:b` is new/,
      );
      expect(message).toMatch(
        /\n    --credential token\.Value@[0-9a-f]{8}=TOKEN_VALUE\n/,
      );
      expect(message).toMatch(
        /\n    --replace key@[0-9a-f]{8}\n\nThen run deploy with the flags that you chose:\n  notation deploy <flags>$/,
      );
      runtime.close();
    });

    it("fails the deploy with each of them before it changes anything", async () => {
      const provider = createProvider();
      const types = defineResources(provider, { rotate: false });
      const runtime = createRuntime();
      await runtime.deploy("first", declareTwo(types, []));
      provider.calls.length = 0;

      const error = await runtime
        .nextProcess("second", declareTwo(types, ["b"]))
        .catch((e: Error) => e);

      expect(
        (error as UnobtainableCredentialError).credentials.map(
          ({ producer }) => producer,
        ),
      ).toEqual(["token", "key"]);
      expect(provider.calls).toEqual([]);
      runtime.close();
    });
  });

  it("fails the plan with the request's hashes in the deploy commands", async () => {
    const types = defineResources(createProvider(), { rotate: false });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    const resources = declare(types, { secrets: ["a", "b"] });
    const hash = instanceHash(
      "credentials",
      resources[1]!,
      (await runtime.state.get("secret:a"))!,
    );

    const error = await createPlan({
      app: "app",
      stage: "test",
      resources,
      state: runtime.state,
      deploymentId: "credentials",
      overrides: { replace: [{ id: "secret:a" }] },
    }).catch((e: Error) => e);

    expect(UnobtainableCredentialError.is(error)).toBe(true);
    expect((error as UnobtainableCredentialError).overrides).toEqual({
      replace: [{ id: "secret:a", instanceHash: hash }],
    });
    expect((error as Error).message).toContain(
      `notation deploy --replace secret:a@${hash} --credential token.Value@`,
    );
    runtime.close();
  });
});

describe("a deploy that fails before a resource took the new value", () => {
  it("rotates again in the next deploy, and updates every resource", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    provider.failSecret = "b";
    await expect(
      runtime.nextProcess("second", declare(types, { secrets: ["a", "b"] })),
    ).rejects.toThrow("The store refused");
    provider.failSecret = undefined;
    provider.calls.length = 0;

    await runtime.nextProcess("third", declare(types, { secrets: ["a", "b"] }));

    expect(provider.calls[0]).toBe("rotate token-0");
    expect(provider.calls.slice(1).sort()).toEqual(["create b", "update a"]);
    expect(provider.secrets.get("a")).toBe("token-value-3");
    expect(provider.secrets.get("b")).toBe("token-value-3");
    runtime.close();
  });
});

describe("a resource that is replaced and takes a credential", () => {
  it("rotates the credential when it is reached, and then updates the resources before it", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a", "b"] }));
    provider.calls.length = 0;

    // Only the name of `b` changes, so its record still has the current
    // version. The token's own decide node does not see that `b` needs a
    // value. The `obtain` node after the decide node of `b` rotates it.
    const [token, a] = declare(types, { secrets: ["a"] });
    const b = new types.Secret("secret:b", {
      config: { name: "b2", Value: (token as any).credentials.Value },
    });
    await runtime.nextProcess("second", [token!, a!, b]);

    // The refresh of `a` runs after the rotation, at the same time as the
    // replace of `b`.
    expect(provider.calls[0]).toBe("rotate token-0");
    expect(provider.calls.slice(1).sort()).toEqual([
      "create b2",
      "delete b",
      "update a",
    ]);
    expect(provider.calls.indexOf("delete b")).toBeLessThan(
      provider.calls.indexOf("create b2"),
    );
    expect(provider.secrets.get("a")).toBe("token-value-2");
    expect(provider.secrets.get("b2")).toBe("token-value-2");

    provider.calls.length = 0;
    await runtime.nextProcess("third", [
      ...declare(types, { secrets: ["a"] }).slice(0, 2),
      b,
    ]);
    expect(provider.calls).toEqual([]);
    runtime.close();
  });

  it("fails without rotate, and takes a value that --credential passes", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: false });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a", "b"] }));
    const renamed = () => {
      const [token, a] = declare(types, { secrets: ["a"] });
      return [
        token!,
        a!,
        new types.Secret("secret:b", {
          config: { name: "b2", Value: (token as any).credentials.Value },
        }),
      ];
    };

    await expect(runtime.nextProcess("second", renamed())).rejects.toThrow(
      "Deploy replaces `secret:b`, which takes `token.Value`.",
    );
    expect(provider.secrets.get("b")).toBe("token-value-1");

    const record = await runtime.state.get("token");
    const version = (record!.output.Value as any).$credential.version;
    const hash = instanceHash("credentials", renamed()[0]!, record!);
    process.env.TEST_TOKEN_VALUE = "passed-value";
    try {
      provider.calls.length = 0;
      await runtime.nextProcess("third", renamed(), {
        replace: [],
        credential: [
          {
            id: "token",
            name: "Value",
            instanceHash: hash,
            variable: "TEST_TOKEN_VALUE",
          },
        ],
      });
    } finally {
      delete process.env.TEST_TOKEN_VALUE;
    }
    // The two secrets do not depend on each other.
    expect(provider.calls.filter((call) => call !== "update a")).toEqual([
      "delete b",
      "create b2",
    ]);
    expect(provider.calls).toHaveLength(3);
    expect(provider.secrets.get("a")).toBe("passed-value");
    expect(provider.secrets.get("b2")).toBe("passed-value");
    const after = await runtime.state.get("token");
    expect((after!.output.Value as any).$credential.version).not.toBe(version);
    expect(runtime.dump()).not.toContain("passed-value");
    runtime.close();
  });
});

describe("a deploy that cannot get a credential for a resource that it replaces", () => {
  it("fails before it changes a resource that comes first", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: false });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a", "b"] }));
    provider.calls.length = 0;
    const [token, a] = declare(types, {
      secrets: [{ name: "a", label: "changed" }],
    });
    const b = new types.Secret("secret:b", {
      config: { name: "b2", Value: (token as any).credentials.Value },
    });

    await expect(
      runtime.nextProcess("second", [token!, a!, b]),
    ).rejects.toThrow("Deploy replaces `secret:b`, which takes `token.Value`.");
    expect(provider.calls).toEqual([]);
    runtime.close();
  });
});

describe("a plan with a resource that is replaced and takes a credential", () => {
  const renamed = (types: ReturnType<typeof defineResources>) => {
    const [token, a] = declare(types, { secrets: ["a"] });
    return [
      token!,
      a!,
      new types.Secret("secret:b", {
        config: { name: "b2", Value: (token as any).credentials.Value },
      }),
    ];
  };

  it("shows the rotation, and the update of the resources before it", async () => {
    const types = defineResources(createProvider(), { rotate: true });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a", "b"] }));

    const plan = await createPlan({
      app: "app",
      stage: "test",
      resources: renamed(types),
      state: runtime.state,
    });

    const [token, a, b] = plan.nodes;
    expect(token).toMatchObject({ decision: "noop", rotates: ["Value"] });
    expect(a).toMatchObject({ decision: "update" });
    expect(b).toMatchObject({ decision: "replace" });
    runtime.close();
  });

  it("fails at the resource without rotate", async () => {
    const types = defineResources(createProvider(), { rotate: false });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a", "b"] }));

    await expect(
      createPlan({
        app: "app",
        stage: "test",
        resources: renamed(types),
        state: runtime.state,
      }),
    ).rejects.toThrow("Deploy replaces `secret:b`, which takes `token.Value`.");
    runtime.close();
  });

  it("shows a value that --credential passes as a new value", async () => {
    const types = defineResources(createProvider(), { rotate: false });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a", "b"] }));

    const plan = await createPlan({
      app: "app",
      stage: "test",
      resources: renamed(types),
      state: runtime.state,
      deploymentId: "credentials",
      overrides: {
        replace: [],
        credential: [{ id: "token", name: "Value", variable: "VALUE" }],
      },
    });

    const [token, a, b] = plan.nodes;
    expect(token).toMatchObject({ decision: "noop", rotates: ["Value"] });
    expect(a).toMatchObject({ decision: "update" });
    expect(b).toMatchObject({ decision: "replace" });
    runtime.close();
  });

  it("passes with --replace of the credential's resource", async () => {
    const types = defineResources(createProvider(), { rotate: false });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a", "b"] }));

    const plan = await createPlan({
      app: "app",
      stage: "test",
      resources: renamed(types),
      state: runtime.state,
      deploymentId: "credentials",
      overrides: { replace: [{ id: "token" }] },
    });

    const [token, a, b] = plan.nodes;
    expect(token).toMatchObject({ decision: "replace" });
    expect(a).toMatchObject({ decision: "update" });
    expect(b).toMatchObject({ decision: "replace" });
    runtime.close();
  });
});

describe("a create that returns a credential its validator rejects", () => {
  it("fails with the credential's name, records the resource, and refuses --credential for it", async () => {
    const Token = resource<{
      Key: { id: string };
      CreateParams: {};
      UpdateParams: {};
      ReadResult: {};
    }>({
      type: "test/credentials/InvalidToken",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        id: {
          propertyType: "computed",
          presence: "required",
          primaryKey: true,
          value: v.string(),
        },
        Value: {
          propertyType: "credential",
          value: v.pipe(v.string(), v.minLength(20)),
        },
      } as const)
      .defineOperations({
        create: async () => ({ id: "token-0", Value: "short-value" }),
        delete: async () => {},
      });
    const runtime = createRuntime();

    const error = await runtime
      .deploy("first", [new Token("token", { config: {} })])
      .catch((e: Error) => e);

    expect((error as Error).message).toContain(
      "create returned a value that its validator rejects for these credentials: Value",
    );
    expect((error as Error).message).not.toContain("short-value");
    expect((await runtime.state.get("token"))?.output.id).toBe("token-0");

    await expect(
      createPlan({
        app: "app",
        stage: "test",
        resources: [new Token("token", { config: {} })],
        state: runtime.state,
        deploymentId: "credentials",
        overrides: {
          replace: [],
          credential: [{ id: "token", name: "Value", variable: "VALUE" }],
        },
      }),
    ).resolves.toMatchObject({
      nodes: [{ id: "token", decision: "noop", rotates: ["Value"] }],
    });
    runtime.close();
  });
});

describe("a re-run after a crash in the create of a resource that takes a credential", () => {
  const crashAfterStep = "notation:deploy:secret%3Aa:create:remote:effect:0";

  it("rotates the credential, and finishes the create with the new value", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const runtime = createRuntime({ crashAfterStep });
    await expect(
      runtime.deploy("first", declare(types, { secrets: ["a"] })),
    ).rejects.toThrow("simulated process crash");
    expect(isCreatingRecord((await runtime.state.get("secret:a"))!)).toBe(true);

    await runtime.abandon("first");
    await runtime.nextProcess("second", declare(types, { secrets: ["a"] }));

    expect(provider.calls).toEqual([
      "create token-0",
      "create a",
      "rotate token-0",
      "create a",
    ]);
    expect(provider.secrets.get("a")).toBe("token-value-2");
    expect(runtime.dump()).not.toContain("token-value");
    runtime.close();
  });

  it("fails without rotate, and the next deploy takes a value that --credential passes", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: false });
    const runtime = createRuntime({ crashAfterStep });
    await expect(
      runtime.deploy("first", declare(types, { secrets: ["a"] })),
    ).rejects.toThrow("simulated process crash");

    await runtime.abandon("first");
    await expect(
      runtime.nextProcess("second", declare(types, { secrets: ["a"] })),
    ).rejects.toThrow(
      "An earlier deploy did not finish the create of `secret:a`, which takes `token.Value`.",
    );

    process.env.TEST_TOKEN_VALUE = "passed-value";
    try {
      const resources = declare(types, { secrets: ["a"] });
      const hash = instanceHash(
        "credentials",
        resources[0]!,
        (await runtime.state.get("token"))!,
      );
      await runtime.nextProcess("third", resources, {
        replace: [],
        credential: [
          {
            id: "token",
            name: "Value",
            instanceHash: hash,
            variable: "TEST_TOKEN_VALUE",
          },
        ],
      });
    } finally {
      delete process.env.TEST_TOKEN_VALUE;
    }
    expect(provider.secrets.get("a")).toBe("passed-value");
    expect(isCreatingRecord((await runtime.state.get("secret:a"))!)).toBe(
      false,
    );
    runtime.close();
  });
});

/** Returns the credential version in a resource's record, at `field`. */
async function recordedVersion(
  runtime: Runtime,
  id: string,
  field: "params" | "output" = "params",
): Promise<string | null> {
  const record = await runtime.state.get(id);
  return (record![field].Value as any).$credential.version;
}

/** Lists the secrets whose stored value is not the token's live value. */
function staleSecrets(provider: Provider): string[] {
  const live = provider.tokens.get("token-0");
  return [...provider.secrets]
    .filter(([, value]) => value !== live)
    .map(([name]) => name);
}

/**
 * A secret with `find` and `read`, whose read reports the marker of the
 * value it received while the secret exists. Its create of `unknown` stores
 * the value and then reports an unknown outcome, once. With `replaceOnly`,
 * only a replace changes its value.
 */
function defineFoundSecret(
  provider: Provider & { unknown?: string },
  { replaceOnly = false }: { replaceOnly?: boolean } = {},
) {
  return resource<SecretSchema>({
    type: replaceOnly
      ? "test/credentials/ReplaceOnlyFoundSecret"
      : "test/credentials/FoundSecret",
    deletes: false,
    provider: "test",
  })
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      Value: {
        propertyType: "param",
        presence: "required",
        sensitive: true,
        ...(replaceOnly ? { immutable: true as const } : {}),
        value: v.string(),
      },
    } as const)
    .defineOperations({
      find: async (params) => {
        if (!provider.secrets.has(params.name)) {
          throw new ResourceNotFoundError(params.name);
        }
        return { name: params.name } as any;
      },
      read: async (key, _context, params) => {
        if (!provider.secrets.has(key.name)) {
          throw new ResourceNotFoundError(key.name);
        }
        return { name: key.name, Value: params?.Value } as any;
      },
      create: async (params) => {
        provider.calls.push(`create ${params.name}`);
        provider.secrets.set(params.name, params.Value);
        if (provider.unknown === params.name) {
          provider.unknown = undefined;
          throw new ResourceCreationUnknownError("socket timed out");
        }
      },
      update: async (key, patch) => {
        if (replaceOnly) throw new Error("only a replace changes a secret");
        provider.calls.push(`update ${key.name}`);
        if (patch.Value !== undefined) {
          provider.secrets.set(key.name, patch.Value);
        }
      },
      delete: async (key) => {
        provider.calls.push(`delete ${key.name}`);
        provider.secrets.delete(key.name);
      },
    });
}

// The step of the operation is in the journal and the state write is not.
// The redelivery runs in a new process that does not have the value in
// memory, so it rotates again. The record must have the version that the
// operation sent, so that the resource's refresh node finds it behind and
// updates it in the same deploy.
describe("a redelivery after the operation of a resource that takes a credential, before its state write", () => {
  it("records the version that an update sent", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const runtime = createRuntime({
      crashAfterStep: "notation:deploy:secret%3Aa:update:remote:attempt:0",
    });
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    // `b` is added, so the token gets a new value, which `a` is updated with.
    const declared = () => declare(types, { secrets: ["a", "b"] });
    await expect(runtime.nextProcess("second", declared())).rejects.toThrow(
      "simulated process crash",
    );
    const sent = await recordedVersion(runtime, "token", "output");

    await runtime.abandon("second");
    provider.calls.length = 0;
    await runtime.nextProcess("second", declared());

    // The update from the journal sent `sent`, and the refresh sends the
    // version that the redelivery rotated to.
    expect(provider.calls[0]).toBe("rotate token-0");
    expect(provider.calls.slice(1).sort()).toEqual(["create b", "update a"]);
    expect(staleSecrets(provider)).toEqual([]);
    const current = await recordedVersion(runtime, "token", "output");
    expect(current).not.toBe(sent);
    expect(await recordedVersion(runtime, "secret:a")).toBe(current);

    provider.calls.length = 0;
    await runtime.nextProcess("third", declared());
    expect(provider.calls).toEqual([]);
    runtime.close();
  });

  it("records the version that a create sent", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const runtime = createRuntime({
      crashAfterStep: "notation:deploy:secret%3Ab:create:remote:effect:0",
    });
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    const declared = () => declare(types, { secrets: ["a", "b"] });
    await expect(runtime.nextProcess("second", declared())).rejects.toThrow(
      "simulated process crash",
    );
    const sent = await recordedVersion(runtime, "token", "output");

    await runtime.abandon("second");
    provider.calls.length = 0;
    await runtime.nextProcess("second", declared());

    // The create from the journal sent `sent`, and the refresh sends the
    // version that the redelivery rotated to.
    expect(provider.calls).toContain("update b");
    expect(provider.calls).not.toContain("create b");
    expect(staleSecrets(provider)).toEqual([]);
    const current = await recordedVersion(runtime, "token", "output");
    expect(current).not.toBe(sent);
    expect(await recordedVersion(runtime, "secret:b")).toBe(current);

    provider.calls.length = 0;
    await runtime.nextProcess("third", declared());
    expect(provider.calls).toEqual([]);
    runtime.close();
  });

  it("records the version that a create sent when its lookup found the resource, and takes it over", async () => {
    const provider: Provider & { unknown?: string } = createProvider();
    const types = defineResources(provider, { rotate: true });
    const FoundSecret = defineFoundSecret(provider);
    const runtime = createRuntime({
      crashAfterStep: "notation:deploy:secret%3Ab:create:remote:effect:0",
    });
    const declared = (secrets: string[]) => {
      const [token, ...rest] = declare(types, { secrets });
      return [
        token!,
        ...rest,
        new FoundSecret("secret:b", {
          config: { name: "b", Value: (token as any).credentials.Value },
        }),
      ];
    };
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    provider.unknown = "b";
    // The create of `b` has an unknown outcome, so the execution waits to
    // look it up.
    await expect(
      runtime.nextProcess("second", declared(["a"])),
    ).resolves.toMatchObject({ status: "suspended" });
    runtime.advance(1_000);
    await expect(runtime.deploy("second", declared(["a"]))).rejects.toThrow(
      "simulated process crash",
    );

    await runtime.abandon("second");
    await runtime.nextProcess("second", declared(["a"]));

    // The comparison after the takeover found `b` behind, and updated it.
    expect(provider.calls.slice(-2).sort()).toEqual(["update a", "update b"]);
    expect(staleSecrets(provider)).toEqual([]);
    expect(await recordedVersion(runtime, "secret:b")).toBe(
      await recordedVersion(runtime, "token", "output"),
    );
    runtime.close();
  });
});

/**
 * The token, `a` that takes its credential, and `b` of `FoundSecret`, which
 * takes it too.
 */
function declareFound(
  types: ReturnType<typeof defineResources>,
  FoundSecret: ReturnType<typeof defineFoundSecret>,
  secrets: string[],
): BaseResource[] {
  const [token, ...rest] = declare(types, { secrets });
  return [
    token!,
    ...rest,
    new FoundSecret("secret:b", {
      config: { name: "b", Value: (token as any).credentials.Value },
    }),
  ];
}

/**
 * A secret whose create and update store the value and then report that
 * they are pending, with a callback context. The next attempt, which
 * receives the context, only checks on the earlier call.
 */
function definePendingSecret(provider: Provider) {
  const pending = () =>
    new ResourceOperationPendingError("not ready", {
      retryAfterMs: 0,
      callbackContext: { started: true },
    });
  return resource<SecretSchema>({
    type: "test/credentials/PendingSecret",
    deletes: false,
    provider: "test",
  })
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      Value: {
        propertyType: "param",
        presence: "required",
        sensitive: true,
        value: v.string(),
      },
    } as const)
    .defineOperations({
      create: async (params, context) => {
        if (context) {
          provider.calls.push(`check ${params.name}`);
          return;
        }
        provider.calls.push(`create ${params.name}`);
        provider.secrets.set(params.name, params.Value);
        throw pending();
      },
      update: async (key, patch, _params, _state, context) => {
        if (context) {
          provider.calls.push(`check ${key.name}`);
          return;
        }
        provider.calls.push(`update ${key.name}`);
        if (patch.Value !== undefined) {
          provider.secrets.set(key.name, patch.Value);
        }
        throw pending();
      },
      delete: async (key) => {
        provider.calls.push(`delete ${key.name}`);
        provider.secrets.delete(key.name);
      },
    });
}

// The first attempt sent the value and reported that it is pending, and the
// process stopped. The redelivery runs in a new process that does not have
// the value in memory, so it rotates again, and the next attempt only checks
// on the call that sent the older value.
describe("a redelivery after a pending attempt of a resource that takes a credential", () => {
  const declared = (
    types: ReturnType<typeof defineResources>,
    PendingSecret: ReturnType<typeof definePendingSecret>,
    secrets: string[],
  ) => {
    const [token, ...rest] = declare(types, { secrets });
    return [
      token!,
      ...rest,
      new PendingSecret("secret:p", {
        config: { name: "p", Value: (token as any).credentials.Value },
      }),
    ];
  };

  it("refreshes a resource whose pending update sent an older version", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const PendingSecret = definePendingSecret(provider);
    const runtime = createRuntime({
      crashAfterStep: "notation:deploy:secret%3Ap:update:remote:attempt:0",
    });
    await runtime.deploy("first", declared(types, PendingSecret, []));
    // `b` is added, so the token gets a new value, which `p` is updated with.
    const next = () => declared(types, PendingSecret, ["b"]);
    await expect(runtime.nextProcess("second", next())).rejects.toThrow(
      "simulated process crash",
    );
    const sent = await recordedVersion(runtime, "token", "output");

    await runtime.abandon("second");
    provider.calls.length = 0;
    await runtime.nextProcess("second", next());

    // The attempt from the journal sent `sent`, and the next attempt only
    // checked on it. The refresh sends the version that the redelivery
    // rotated to.
    expect(provider.calls.slice(-3)).toEqual([
      "check p",
      "update p",
      "check p",
    ]);
    expect(staleSecrets(provider)).toEqual([]);
    const current = await recordedVersion(runtime, "token", "output");
    expect(current).not.toBe(sent);
    expect(await recordedVersion(runtime, "secret:p")).toBe(current);

    provider.calls.length = 0;
    await runtime.nextProcess("third", next());
    expect(provider.calls).toEqual([]);
    runtime.close();
  });

  it("refreshes a resource whose pending create sent an older version", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const PendingSecret = definePendingSecret(provider);
    const runtime = createRuntime({
      crashAfterStep: "notation:deploy:secret%3Ap:create:remote:effect:0",
    });
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    const next = () => declared(types, PendingSecret, ["a"]);
    await expect(runtime.nextProcess("second", next())).rejects.toThrow(
      "simulated process crash",
    );
    const sent = await recordedVersion(runtime, "token", "output");

    await runtime.abandon("second");
    provider.calls.length = 0;
    await runtime.nextProcess("second", next());

    // The attempt from the journal sent `sent`, and the next attempt only
    // checked on it. The refresh sends the version that the redelivery
    // rotated to. `a` shares a batch with `p`, so its refresh can come
    // between these calls.
    expect(
      provider.calls.filter((call) => call.endsWith(" p")).slice(-3),
    ).toEqual(["check p", "update p", "check p"]);
    expect(staleSecrets(provider)).toEqual([]);
    const current = await recordedVersion(runtime, "token", "output");
    expect(current).not.toBe(sent);
    expect(await recordedVersion(runtime, "secret:p")).toBe(current);

    provider.calls.length = 0;
    await runtime.nextProcess("third", next());
    expect(provider.calls).toEqual([]);
    runtime.close();
  });
});

describe("a redelivery after a crash inside the create of a resource that takes a credential", () => {
  // The provider stored `b`, and the process stopped before the effect
  // recorded the result, so the effect is pending.
  it("continues the pending create, takes `b` over and updates it", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const FoundSecret = defineFoundSecret(provider);
    const runtime = createRuntime({
      crashBeforeSettle: "notation:create:second:secret%3Ab:0",
    });
    const declared = () => declareFound(types, FoundSecret, ["a"]);
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    await expect(runtime.nextProcess("second", declared())).rejects.toThrow(
      "simulated process crash",
    );
    expect(provider.secrets.get("b")).toBe("token-value-2");
    expect(isCreatingRecord((await runtime.state.get("secret:b"))!)).toBe(true);
    const sent = await recordedVersion(runtime, "token", "output");

    // The redelivery does not have the value in memory, so it rotates again.
    // The effect's input keeps the version that the first delivery sent, so
    // the effect continues, and its lookup finds `b`. The read reports only
    // the marker it received, so `b` is recorded with the version that the
    // first delivery sent, and its refresh sends the new value.
    await runtime.abandon("second");
    provider.calls.length = 0;
    await runtime.nextProcess("second", declared());
    expect(provider.calls[0]).toBe("rotate token-0");
    expect(provider.calls.slice(1).sort()).toEqual(["update a", "update b"]);
    expect(staleSecrets(provider)).toEqual([]);
    const current = await recordedVersion(runtime, "token", "output");
    expect(current).not.toBe(sent);
    expect(await recordedVersion(runtime, "secret:b")).toBe(current);

    provider.calls.length = 0;
    await runtime.nextProcess("third", declared());
    expect(provider.calls).toEqual([]);
    runtime.close();
  });
});

/**
 * A source whose value is `source-value`, and `b` of `FoundSecret`, which
 * takes it.
 */
function declareSourced(
  provider: Provider,
  FoundSecret: ReturnType<typeof defineFoundSecret>,
): BaseResource[] {
  const Source = credentialSourceResource<{
    Params: { key: string };
    Value: string;
  }>({ type: "test/credentials/Source", deletes: false, provider: "test" })
    .defineSchema({
      key: { propertyType: "param", presence: "required", value: v.string() },
      revision: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
      value: { propertyType: "credential", value: v.string() },
    } as const)
    .defineOperations({
      read: async () => ({ revision: "1" }),
      loadCredential: async () => "source-value",
    });
  const source = new Source("source", { config: { key: "source" } });
  return [
    source,
    new FoundSecret("secret:b", {
      config: { name: "b", Value: source.credentials.value },
    }),
  ];
}

describe("a takeover of a resource that takes a credential, where deploy sent no create", () => {
  // `read` reports the marker of the params it received, which does not show
  // the value that `b` stores. The same applies to the read of an unfinished
  // create and to "already exists".
  it("updates the resource with the value after the takeover", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const FoundSecret = defineFoundSecret(provider);
    const runtime = createRuntime();
    provider.secrets.set("b", "an-old-value");

    await runtime.deploy("first", declareFound(types, FoundSecret, []));

    expect(provider.calls).toEqual(["create token-0", "update b"]);
    expect(staleSecrets(provider)).toEqual([]);
    expect(await recordedVersion(runtime, "secret:b")).toBe(
      await recordedVersion(runtime, "token", "output"),
    );

    provider.calls.length = 0;
    await runtime.nextProcess("second", declareFound(types, FoundSecret, []));
    expect(provider.calls).toEqual([]);
    runtime.close();
  });

  // Deploy does not trust the read, so it cannot tell a current value from
  // an old one, and it updates `b` anyway.
  it("updates a resource that already holds the value", async () => {
    const provider = createProvider();
    const FoundSecret = defineFoundSecret(provider);
    const runtime = createRuntime();
    provider.secrets.set("b", "source-value");

    await runtime.deploy("first", declareSourced(provider, FoundSecret));
    await runtime.nextProcess("second", declareSourced(provider, FoundSecret));

    expect(provider.calls).toEqual(["update b"]);
    expect(provider.secrets.get("b")).toBe("source-value");
    runtime.close();
  });
});

describe("a credential in a param that only a replace changes", () => {
  type HolderSchema = {
    Key: { name: string };
    CreateParams: { name: string; Values?: string[] };
    UpdateParams: { Values?: string[] };
    ReadResult: {};
  };

  const plan = (resources: BaseResource[], runtime: Runtime) =>
    createPlan({
      app: "app",
      stage: "test",
      resources,
      state: runtime.state,
    });

  const refusal = (field: string, reason: string) =>
    `secret:b cannot take the credential Value of token in ${field}: ${reason}, and each new value of the credential would replace secret:b. Take the credential in a param that an update can change.`;

  // Any rotation, such as one for a new consumer, would replace `b`, even
  // when `b` stores data.
  it("fails plan and deploy before any call", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const FoundSecret = defineFoundSecret(provider, { replaceOnly: true });
    const runtime = createRuntime();
    const declared = () => declareFound(types, FoundSecret, []);
    const message = refusal(
      "Value",
      "Value is a param that only a replace changes",
    );

    await expect(plan(declared(), runtime)).rejects.toThrow(message);
    await expect(runtime.deploy("first", declared())).rejects.toThrow(message);
    expect(provider.calls).toEqual([]);
    runtime.close();
  });

  // Without the refusal, deploy would take `b` over and record the source's
  // version, whatever value `b` stored.
  it("fails the deploy of a resource that deploy would take over", async () => {
    const provider = createProvider();
    const FoundSecret = defineFoundSecret(provider, { replaceOnly: true });
    const runtime = createRuntime();
    provider.secrets.set("b", "source-value");

    await expect(
      runtime.deploy("first", declareSourced(provider, FoundSecret)),
    ).rejects.toThrow(
      "secret:b cannot take the credential value of source in Value",
    );
    expect(provider.calls).toEqual([]);
    expect(await runtime.state.get("secret:b")).toBeUndefined();
    runtime.close();
  });

  const values = {
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value: v.array(v.string()),
    collect: (items: string[][]) => items.flat(),
  } as const;

  const defineHolder = (
    provider: Provider,
    { immutable, update }: { immutable: boolean; update: boolean },
  ) =>
    resource<HolderSchema>({
      type: "test/credentials/Holder",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          immutable: true,
          primaryKey: true,
          value: v.string(),
        },
        Values: immutable ? { ...values, immutable: true } : values,
      } as const)
      .defineOperations({
        create: async (params) =>
          void provider.calls.push(`create ${params.name}`),
        ...(update
          ? {
              update: async (key: { name: string }) =>
                void provider.calls.push(`update ${key.name}`),
            }
          : {}),
        delete: async () => undefined,
      });

  const declareContributed = (
    types: ReturnType<typeof defineResources>,
    Holder: ReturnType<typeof defineHolder>,
  ): BaseResource[] => {
    const token = new types.Token("token", { config: { scope: "read" } });
    const holder = new Holder("secret:b", { config: { name: "b" } });
    holder.contribute({ Values: [token.credentials.Value] } as any);
    return [token, holder];
  };

  it.each([
    [
      "is immutable",
      { immutable: true, update: true },
      "Values is a param that only a replace changes",
    ],
    [
      "belongs to a resource with no update",
      { immutable: false, update: false },
      "test/credentials/Holder has no update, so only a replace changes Values",
    ],
  ])(
    "fails plan and deploy when a contribution gives it, and the param %s",
    async (_, options, reason) => {
      const provider = createProvider();
      const types = defineResources(provider, { rotate: true });
      const Holder = defineHolder(provider, options);
      const runtime = createRuntime();
      const declared = () => declareContributed(types, Holder);
      const message = refusal("Values", reason);

      await expect(plan(declared(), runtime)).rejects.toThrow(message);
      await expect(runtime.deploy("first", declared())).rejects.toThrow(
        message,
      );
      expect(provider.calls).toEqual([]);
      runtime.close();
    },
  );

  // Plan sees the marker once the credential's resource has a record.
  it("fails plan and deploy when a function contribution gives it", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const Holder = defineHolder(provider, { immutable: true, update: true });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: [] }));
    provider.calls.length = 0;
    const declared = () => {
      const token = new types.Token("token", { config: { scope: "read" } });
      const holder = new Holder("secret:b", { config: { name: "b" } });
      holder.contribute(
        ({ deps }: any) => ({ Values: [deps.token.credentials.Value] }),
        { deps: { token } },
      );
      return [token, holder];
    };
    const message = refusal(
      "Values",
      "Values is a param that only a replace changes",
    );

    await expect(plan(declared(), runtime)).rejects.toThrow(message);
    await expect(runtime.deploy("second", declared())).rejects.toThrow(message);
    expect(provider.calls).toEqual([]);
    runtime.close();
  });

  it("allows a contribution to a param that an update changes", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const Holder = defineHolder(provider, { immutable: false, update: true });
    const runtime = createRuntime();

    await runtime.deploy("first", declareContributed(types, Holder));

    expect(provider.calls).toEqual(["create token-0", "create b"]);
    runtime.close();
  });
});

describe("the state that an operation receives", () => {
  it("has no marker for a credential that the resource takes", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    await runtime.nextProcess(
      "second",
      declare(types, { secrets: [{ name: "a", label: "new" }] }),
    );
    expect(provider.updateState).toEqual({ name: "a" });
    runtime.close();
  });
});

describe("a hidden param that takes a credential", () => {
  it("fails the plan", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const resources = declare(types, { secrets: ["a"] });
    (resources[1]!.schema as any).Value = {
      ...resources[1]!.schema.Value,
      hidden: true,
    };
    const runtime = createRuntime();
    await expect(
      createPlan({
        app: "app",
        stage: "test",
        resources,
        state: runtime.state,
      }),
    ).rejects.toThrow("Value is a hidden param");
    runtime.close();
  });
});

describe("an update that does not change a credential", () => {
  it("does not rotate it", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: true });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    provider.calls.length = 0;

    await runtime.nextProcess(
      "second",
      declare(types, { secrets: [{ name: "a", label: "new" }] }),
    );

    expect(provider.calls).toEqual(["update a"]);
    expect(provider.secrets.get("a")).toBe("token-value-1");
    runtime.close();
  });
});

describe("an update that moves a credential to another binding", () => {
  type WorkerSchema = {
    Key: { name: string };
    CreateParams: { name: string; Secrets: Record<string, string> };
    UpdateParams: { Secrets: Record<string, string> };
    ReadResult: {};
  };

  // As a Worker does: a binding whose value is undefined keeps the value
  // that the Worker holds, and a binding that is not in Secrets is deleted.
  const defineWorker = (workers: Map<string, Record<string, string>>) =>
    resource<WorkerSchema>({
      type: "test/credentials/Worker",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          immutable: true,
          primaryKey: true,
          value: v.string(),
        },
        Secrets: {
          propertyType: "param",
          presence: "required",
          sensitive: true,
          value: v.record(v.string(), v.string()),
        },
      } as const)
      .defineOperations({
        create: async (params) => {
          workers.set(params.name, { ...params.Secrets });
        },
        update: async (key, _patch, params) => {
          const stored = workers.get(key.name) ?? {};
          const next: Record<string, string> = {};
          for (const [binding, value] of Object.entries(params.Secrets)) {
            if (value !== undefined) next[binding] = value;
            else if (binding in stored) next[binding] = stored[binding]!;
          }
          workers.set(key.name, next);
        },
        delete: async (key) => {
          workers.delete(key.name);
        },
      });

  const declareWorker = (
    types: ReturnType<typeof defineResources>,
    Worker: ReturnType<typeof defineWorker>,
    bindings: string[],
  ): BaseResource[] => {
    const token = new types.Token("token", { config: { scope: "read" } });
    return [
      token,
      new Worker("worker", {
        config: {
          name: "worker",
          Secrets: Object.fromEntries(
            bindings.map((binding) => [binding, token.credentials.Value]),
          ),
        },
      }),
    ];
  };

  const plan = (resources: BaseResource[], runtime: Runtime) =>
    createPlan({
      app: "app",
      stage: "test",
      resources,
      state: runtime.state,
    });

  it("fails at plan and deploy, without rotate, when a binding is renamed", async () => {
    const workers = new Map<string, Record<string, string>>();
    const types = defineResources(createProvider(), { rotate: false });
    const Worker = defineWorker(workers);
    const runtime = createRuntime();
    await runtime.deploy("first", declareWorker(types, Worker, ["A"]));
    clearHeldCredentials();

    const renamed = () => declareWorker(types, Worker, ["B"]);
    const planned = await plan(renamed(), runtime).catch((e: Error) => e);
    const deployed = await runtime
      .deploy("second", renamed())
      .catch((e: Error) => e);

    expect(UnobtainableCredentialError.is(planned)).toBe(true);
    expect(UnobtainableCredentialError.is(deployed)).toBe(true);
    expect(workers.get("worker")).toEqual({ A: "token-value-1" });
    runtime.close();
  });

  it("rotates, with rotate, when a binding is renamed, and plans the rotate", async () => {
    const workers = new Map<string, Record<string, string>>();
    const types = defineResources(createProvider(), { rotate: true });
    const Worker = defineWorker(workers);
    const runtime = createRuntime();
    await runtime.deploy("first", declareWorker(types, Worker, ["A"]));
    clearHeldCredentials();

    const planned = await plan(declareWorker(types, Worker, ["B"]), runtime);
    await runtime.deploy("second", declareWorker(types, Worker, ["B"]));

    expect(planned.nodes[0]).toMatchObject({
      decision: "noop",
      rotates: ["Value"],
    });
    expect(workers.get("worker")).toEqual({ B: "token-value-2" });
    runtime.close();
  });

  it("rotates, with rotate, for a second binding of the same credential", async () => {
    const workers = new Map<string, Record<string, string>>();
    const types = defineResources(createProvider(), { rotate: true });
    const Worker = defineWorker(workers);
    const runtime = createRuntime();
    await runtime.deploy("first", declareWorker(types, Worker, ["A"]));
    clearHeldCredentials();

    const planned = await plan(
      declareWorker(types, Worker, ["A", "B"]),
      runtime,
    );
    await runtime.deploy("second", declareWorker(types, Worker, ["A", "B"]));

    expect(planned.nodes[0]).toMatchObject({
      decision: "noop",
      rotates: ["Value"],
    });
    expect(workers.get("worker")).toEqual({
      A: "token-value-2",
      B: "token-value-2",
    });
    runtime.close();
  });
});

describe("an update that rotates a credential that the resource takes in two fields", () => {
  type PairSchema = {
    Key: { name: string };
    CreateParams: { name: string; First: string; Second: string };
    UpdateParams: { First?: string; Second?: string };
    ReadResult: {};
  };

  // Stores each field as the secret `<name>.<field>`. Its read reports the
  // marker of each field that the remote still stores, and an empty value
  // for a field that it lost.
  const definePair = (provider: Provider, lost: Set<string>) =>
    resource<PairSchema>({
      type: "test/credentials/Pair",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          immutable: true,
          primaryKey: true,
          value: v.string(),
        },
        First: {
          propertyType: "param",
          presence: "required",
          sensitive: true,
          value: v.string(),
        },
        Second: {
          propertyType: "param",
          presence: "required",
          sensitive: true,
          value: v.string(),
        },
      } as const)
      .defineOperations({
        create: async (params) => {
          provider.calls.push(`create ${params.name}`);
          provider.secrets.set(`${params.name}.First`, params.First);
          provider.secrets.set(`${params.name}.Second`, params.Second);
        },
        update: async (key, patch) => {
          provider.calls.push(
            `update ${key.name} ${Object.keys(patch).sort().join(",")}`,
          );
          for (const field of ["First", "Second"] as const) {
            const value = patch[field];
            if (value === undefined) continue;
            provider.secrets.set(`${key.name}.${field}`, value);
            lost.delete(field);
          }
        },
        read: async (key, _context, params) => ({
          name: key.name,
          ...Object.fromEntries(
            (["First", "Second"] as const).map((field) => [
              field,
              lost.has(field) ? "" : params?.[field],
            ]),
          ),
        }),
        delete: async (key) => {
          provider.calls.push(`delete ${key.name}`);
          provider.secrets.delete(`${key.name}.First`);
          provider.secrets.delete(`${key.name}.Second`);
        },
      });

  it("sends every field that takes the credential, after a drift update rotates it", async () => {
    const provider = createProvider();
    const lost = new Set<string>();
    const types = defineResources(provider, { rotate: true });
    const Pair = definePair(provider, lost);
    const runtime = createRuntime({ driftDetection: true });
    const declared = () => {
      const token = new types.Token("token", { config: { scope: "read" } });
      return [
        token,
        new Pair("pair", {
          config: {
            name: "pair",
            First: token.credentials.Value,
            Second: token.credentials.Value,
          },
        }),
      ];
    };
    await runtime.deploy("first", declared());
    lost.add("First");
    provider.calls.length = 0;

    await runtime.nextProcess("second", declared());

    expect(provider.calls).toEqual([
      "rotate token-0",
      "update pair First,Second",
    ]);
    expect(staleSecrets(provider)).toEqual([]);
    runtime.close();
  });
});

describe("--credential", () => {
  const passed = async (
    types: ReturnType<typeof defineResources>,
    runtime: ReturnType<typeof createRuntime>,
    hash?: string,
  ) => {
    const resources = declare(types, { secrets: ["a"] });
    return runtime.nextProcess("second", resources, {
      replace: [],
      credential: [
        {
          id: "token",
          name: "Value",
          instanceHash: hash ?? (await tokenHash(runtime, resources[0]!)),
          variable: "TEST_TOKEN_VALUE",
        },
      ],
    });
  };
  const tokenHash = async (
    runtime: ReturnType<typeof createRuntime>,
    token: Parameters<typeof instanceHash>[1],
  ) => instanceHash("credentials", token, (await runtime.state.get("token"))!);

  beforeEach(() => {
    process.env.TEST_TOKEN_VALUE = "passed-value";
    return () => {
      delete process.env.TEST_TOKEN_VALUE;
    };
  });

  it("gives every resource that takes the credential the value, and keeps the resource", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: false });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    provider.calls.length = 0;

    await passed(types, runtime);

    expect(provider.calls).toEqual(["update a"]);
    expect(provider.secrets.get("a")).toBe("passed-value");
    runtime.close();
  });

  it("fails when the instance hash is not the one of the resource", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: false });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    provider.calls.length = 0;

    const error = await passed(types, runtime, "0badbeef").catch(
      (e: Error) => e,
    );

    const hash = await tokenHash(runtime, declare(types, { secrets: [] })[0]!);
    expect((error as Error).message).toBe(
      `--credential token.Value: token has the instance hash ${hash} in this stage, not 0badbeef.`,
    );
    expect(provider.calls).toEqual([]);
    runtime.close();
  });

  it("fails for a credential with rotate", async () => {
    const types = defineResources(createProvider(), { rotate: true });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));

    await expect(passed(types, runtime)).rejects.toThrow(
      "--credential is accepted only for a credential without rotate",
    );
    runtime.close();
  });

  it("fails when deploy replaces the credential's resource", async () => {
    const provider = createProvider();
    const types = defineResources(provider, { rotate: false });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    const overrides = {
      replace: [],
      credential: [
        {
          id: "token",
          name: "Value",
          instanceHash: await tokenHash(
            runtime,
            declare(types, { secrets: [] })[0]!,
          ),
          variable: "TEST_TOKEN_VALUE",
        },
      ],
    };
    const replaced = () => declare(types, { scope: "write", secrets: ["a"] });
    const message =
      "--credential token.Value cannot be given when deploy replaces token";
    provider.calls.length = 0;

    await expect(
      createPlan({
        app: "app",
        stage: "test",
        resources: replaced(),
        state: runtime.state,
        deploymentId: "credentials",
        overrides,
      }),
    ).rejects.toThrow(message);
    await expect(
      runtime.nextProcess("second", replaced(), overrides),
    ).rejects.toThrow(message);
    expect(provider.calls).toEqual([]);
    runtime.close();
  });

  it("fails when its variable is not set", async () => {
    const types = defineResources(createProvider(), { rotate: false });
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a"] }));
    delete process.env.TEST_TOKEN_VALUE;

    await expect(passed(types, runtime)).rejects.toThrow(
      "--credential token.Value reads TEST_TOKEN_VALUE, which is not set.",
    );
    runtime.close();
  });

  // The token takes a contribution that reads the name of `secret:m`, which
  // reads the token's ID, so the token is the placeholder of their cycle.
  // Its first node keeps the token as it is, and makes no change that would
  // apply the `--credential` flag.
  it("gives the value to a placeholder's consumers, when its first node keeps it", async () => {
    const provider = createProvider();
    const Token = resource<any>({
      type: "test/credentials/LinkedToken",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        scope: {
          propertyType: "param",
          presence: "required",
          immutable: true,
          value: v.string(),
        },
        links: {
          propertyType: "param",
          presence: "optional",
          value: v.array(v.string()),
          collect: (items: string[][]) => items.flat(),
        },
        id: {
          propertyType: "computed",
          presence: "required",
          primaryKey: true,
          value: v.string(),
        },
        Value: { propertyType: "credential", value: v.string() },
      } as any)
      .defineOperations({
        create: async () => {
          provider.calls.push("create token-0");
          provider.tokens.set("token-0", "token-value-1");
          return { id: "token-0", Value: "token-value-1" };
        },
        update: async (key: any) => {
          provider.calls.push(`update ${key.id}`);
        },
        delete: async (key: any) => {
          provider.calls.push(`delete ${key.id}`);
        },
      } as any);
    const { Secret } = defineResources(provider, { rotate: false });
    const declared = ({ cycle = true } = {}) => {
      const token = new Token("token", { config: { scope: "read" } });
      const member = new Secret("secret:m", {
        config: { name: "m", Value: "plain", label: token.outputRef("id") },
      } as any);
      if (cycle) {
        token.contribute({ links: [member.outputRef("name")] } as any);
      }
      const secret = new Secret("secret:a", {
        config: { name: "a", Value: (token.credentials as any).Value },
      });
      return [token, member, secret];
    };
    const runtime = createRuntime();
    // Only the process that created the token has the value in memory, so
    // the cycle is formed in a later deploy.
    await runtime.deploy("first", declared({ cycle: false }));
    await runtime.nextProcess("second", declared());
    expect(provider.secrets.get("a")).toBe("token-value-1");
    provider.calls.length = 0;

    const resources = declared();
    await runtime.nextProcess("third", resources, {
      replace: [],
      credential: [
        {
          id: "token",
          name: "Value",
          instanceHash: await tokenHash(runtime, resources[0]!),
          variable: "TEST_TOKEN_VALUE",
        },
      ],
    });

    expect(provider.calls).toEqual(["update a"]);
    expect(provider.secrets.get("a")).toBe("passed-value");
    runtime.close();
  });
});

describe("a placeholder of a cycle that produces a credential, taken by a new resource outside the cycle", () => {
  type CycleSchema = {
    Key: { name: string };
    CreateParams: { name: string; bindings?: string[] };
    UpdateParams: { bindings?: string[] };
    ReadResult: {};
  };

  const bindings = {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.string()),
    collect: (items: string[][]) => items.flat(),
  } as const;
  const name = {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.string(),
  } as const;

  function declareCycle(rotate: boolean) {
    const provider = createProvider();
    const { Secret } = defineResources(provider, { rotate: false });
    let issued = 0;
    const issue = () => `cycle-token-value-${(issued += 1)}`;
    const Token = resource<CycleSchema>({
      type: "test/credentials/CycleToken",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name,
        bindings,
        Value: { propertyType: "credential", value: v.string() },
      } as const)
      .defineOperations({
        create: async (params) => {
          provider.calls.push(`create ${params.name}`);
          return { Value: issue() };
        },
        update: async (key) => void provider.calls.push(`update ${key.name}`),
        ...(rotate
          ? {
              rotate: {
                Value: async (key) => {
                  provider.calls.push(`rotate ${key.name}`);
                  return issue();
                },
              },
            }
          : {}),
        delete: async () => undefined,
      });
    const Peer = resource<CycleSchema>({
      type: "test/credentials/CyclePeer",
      deletes: false,
      provider: "test",
    })
      .defineSchema({ name, bindings } as const)
      .defineOperations({
        create: async (params) =>
          void provider.calls.push(`create ${params.name}`),
        update: async (key) => void provider.calls.push(`update ${key.name}`),
        delete: async () => undefined,
      });
    const token = new Token("token", { config: { name: "token" } });
    const peer = new Peer("peer", { config: { name: "peer" } });
    token.contribute({ bindings: [peer.outputRef("name")] } as any);
    peer.contribute({ bindings: [token.outputRef("name")] } as any);
    const secret = new Secret("secret:a", {
      config: { name: "a", Value: token.credentials.Value },
    });
    return { provider, resources: [token, peer, secret] };
  }

  it.each([false, true])(
    "takes the value that the placeholder's create returned (rotate: %s)",
    async (rotate) => {
      const { provider, resources } = declareCycle(rotate);
      const runtime = createRuntime();

      await runtime.deploy("first", resources);

      expect(provider.calls).toEqual([
        "create token",
        "create peer",
        "update token",
        "create a",
      ]);
      expect(provider.secrets.get("a")).toBe("cycle-token-value-1");
      runtime.close();
    },
  );
});

describe("credentialVariable", () => {
  it("names a variable from the resource ID and credential name", () => {
    expect(credentialVariable("api-token", "Value")).toBe("API_TOKEN_VALUE");
  });

  it("starts with an underscore when the name would start with a digit", () => {
    expect(credentialVariable("1password:token", "Value")).toBe(
      "_1PASSWORD_TOKEN_VALUE",
    );
  });
});

it("sends a credential again after an update whose outcome was not recorded, when the code goes back to the credential in the record", async () => {
  const provider = createProvider();
  const types = defineResources(provider, { rotate: true });
  const runtime = createRuntime();
  const declare = (source: "one" | "two") => {
    const tokens = {
      one: new types.Token("one", { config: { scope: "one" } }),
      two: new types.Token("two", { config: { scope: "two" } }),
    };
    return [
      tokens.one,
      tokens.two,
      new types.Secret("secret", {
        config: {
          name: "a",
          Value: (tokens[source] as any).credentials.Value,
        },
      }),
    ];
  };
  await runtime.deploy("first", declare("one"));
  const held = provider.secrets.get("a");
  provider.loseReply = true;
  await expect(runtime.nextProcess("second", declare("two"))).rejects.toThrow(
    "lost reply",
  );
  expect(provider.secrets.get("a")).not.toBe(held);
  await runtime.abandon("second");
  provider.loseReply = false;
  await runtime.nextProcess("third", declare("one"));

  const one = (await runtime.state.get("one"))!.output.id as string;
  expect(provider.secrets.get("a")).toBe(provider.tokens.get(one));
  expect((await runtime.state.get("secret"))!.pendingUpdate).toBeUndefined();
  provider.calls.length = 0;
  await runtime.nextProcess("quiet", declare("one"));
  expect(provider.calls).toEqual([]);
  runtime.close();
});
