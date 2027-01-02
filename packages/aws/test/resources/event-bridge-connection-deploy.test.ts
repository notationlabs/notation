import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sources } from "@notation/std/resources";
import { EventBridgeConnection } from "src/resources/event-bridge";
import { fakeDeploys, refusal } from "./fake-deploy";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

type Live = Record<string, any>;
type Config = NonNullable<
  ConstructorParameters<typeof EventBridgeConnection>[1]
>["config"];

const PRIVATE = {
  ResourceParameters: {
    ResourceConfigurationArn: `arn:aws:vpc-lattice:us-east-1:123456789012:resourceconfiguration/rcfg-${"1".repeat(17)}`,
  },
};
const PUBLIC = { ResourceParameters: { ResourceConfigurationArn: "" } };

let connection: Live | undefined;
let made: number;
/** The states of the next reads. */
let states: string[];
/** The states after the next change. */
let settles: string[];
let errors: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = errors[call]?.shift();
  if (error) throw error;
};
/** Returns the parameters as EventBridge does, without a secret. */
const readable = ({
  BasicAuthParameters: basic,
  ApiKeyAuthParameters: key,
  OAuthParameters: oauth,
  ConnectivityParameters: connectivity,
  ...rest
}: Live) => ({
  ...rest,
  ...(basic && { BasicAuthParameters: { Username: basic.Username } }),
  ...(key && { ApiKeyAuthParameters: { ApiKeyName: key.ApiKeyName } }),
  ...(oauth && {
    OAuthParameters: {
      ...oauth,
      ClientParameters: { ClientID: oauth.ClientParameters.ClientID },
    },
  }),
  ConnectivityParameters: associated(connectivity),
});
const associated = (value: Live | undefined) =>
  value?.ResourceParameters.ResourceConfigurationArn
    ? {
        ResourceParameters: {
          ...value.ResourceParameters,
          ResourceAssociationArn: "association",
        },
      }
    : undefined;

beforeEach(() => {
  connection = undefined;
  made = 0;
  states = [];
  settles = ["AUTHORIZED"];
  errors = {};
  fake = fakeDeploys(
    "eventbridge",
    "EventBridgeClient",
    {
      DescribeConnection() {
        const state = states.shift();
        if (state === "GONE") connection = undefined;
        if (!connection) throw refusal("ResourceNotFoundException");
        if (state) connection.ConnectionState = state;
        return connection;
      },
      CreateConnection({ AuthParameters, ...settings }) {
        failing("CreateConnection");
        if (connection) throw refusal("ResourceAlreadyExistsException");
        connection = {
          ...settings,
          InvocationConnectivityParameters: associated(
            settings.InvocationConnectivityParameters,
          ),
          AuthParameters: readable(AuthParameters),
          ConnectionArn: `arn:connection/${settings.Name}/${++made}`,
          SecretArn: "arn:secret",
          StateReason: "401 from the endpoint.",
        };
        states = ["CREATING", "AUTHORIZING", ...settles];
      },
      UpdateConnection({ Name: _name, AuthParameters, ...settings }) {
        failing("UpdateConnection");
        if (settings.InvocationConnectivityParameters) {
          settings.InvocationConnectivityParameters = associated(
            settings.InvocationConnectivityParameters,
          );
        }
        Object.assign(connection!, settings);
        if (AuthParameters)
          connection!.AuthParameters = readable(AuthParameters);
        states = ["UPDATING", "AUTHORIZING", ...settles];
      },
      DeleteConnection() {
        states = ["DELETING", "DELETING", "GONE"];
      },
    },
    [EventBridgeConnection],
  );
});

afterEach(() => fake.close());

const basic = {
  AuthorizationType: "BASIC",
  BasicAuthParameters: { Username: "shop" },
};
const apiKey = {
  AuthorizationType: "API_KEY",
  ApiKeyAuthParameters: { ApiKeyName: "x-api-key" },
};
const oauth = {
  AuthorizationType: "OAUTH_CLIENT_CREDENTIALS",
  OAuthParameters: {
    ClientID: "client",
    AuthorizationEndpoint: "https://auth.example.com/token",
    HttpMethod: "POST",
    OAuthHttpParameters: {
      BodyParameters: [
        { Key: "scope", Value: "orders", IsValueSecret: false as const },
      ],
    },
  },
};
const SECRET: Record<string, string> = {
  BASIC: "Password",
  API_KEY: "ApiKeyValue",
  OAUTH_CLIENT_CREDENTIALS: "ClientSecret",
};

/** Declares a connection with the given version of its secret. */
const declare =
  (config: Live = basic, version = "1") =>
  () => {
    vi.stubEnv("SECRET", `hunter-${version}`);
    const source = new sources.Env("secret", {
      config: { key: "SECRET", version },
    });
    new EventBridgeConnection("connection", {
      config: {
        Name: "orders",
        [SECRET[config.AuthorizationType]!]: source.credentials.value,
        ...config,
      } as unknown as Config,
    });
  };
const taken = () => fake.writes.splice(0);
const everything = async () =>
  `${fake.reported()}${JSON.stringify(await fake.record("connection"))}`;

it.each([
  [basic, { BasicAuthParameters: { Username: "shop", Password: "hunter-1" } }],
  [
    apiKey,
    {
      ApiKeyAuthParameters: {
        ApiKeyName: "x-api-key",
        ApiKeyValue: "hunter-1",
      },
    },
  ],
  [
    oauth,
    {
      OAuthParameters: {
        ClientParameters: { ClientID: "client", ClientSecret: "hunter-1" },
        AuthorizationEndpoint: "https://auth.example.com/token",
        HttpMethod: "POST",
        OAuthHttpParameters: oauth.OAuthParameters.OAuthHttpParameters,
      },
    },
  ],
])(
  "creates the connection %#, and then changes nothing",
  async (config, sent) => {
    await fake.deploy(declare(config));
    expect(taken()).toEqual([
      [
        "CreateConnection",
        expect.objectContaining({
          Name: "orders",
          AuthorizationType: config.AuthorizationType,
          AuthParameters: expect.objectContaining(sent),
        }),
      ],
    ]);
    expect((await fake.record("connection")).output).toMatchObject({
      ConnectionArn: "arn:connection/orders/1",
      SecretArn: "arn:secret",
    });
    await fake.deployWithDrift(declare(config));
    expect(fake.writes).toEqual([]);
    expect(await everything()).not.toContain("hunter");
  },
);

it("refuses a name that is taken", async () => {
  connection = { Name: "orders", ConnectionState: "AUTHORIZED" };
  await expect(fake.deploy(declare())).rejects.toThrow("already exists");
  connection = undefined;
  errors.CreateConnection = [refusal("ResourceAlreadyExistsException")];
  await expect(fake.deploy(declare())).rejects.toThrow("already exists");
  expect(await fake.record("connection")).toBeUndefined();
});

it("sends the secret again after the authorization failed", async () => {
  settles = ["DEAUTHORIZED"];
  await expect(fake.deploy(declare())).rejects.toThrow("401 from the endpoint");
  taken();
  // It fails once more without a change, and then the endpoint is corrected.
  await expect(fake.deploy(declare())).rejects.toThrow("401 from the endpoint");
  expect(taken().map(([call]) => call)).toEqual(["UpdateConnection"]);
  settles = ["AUTHORIZED"];
  await fake.deployWithDrift(declare());
  expect(fake.writes[0]![1].AuthParameters.BasicAuthParameters).toEqual({
    Username: "shop",
    Password: "hunter-1",
  });
  expect(connection!.ConnectionState).toBe("AUTHORIZED");
});

it("changes the secret, and doesn't take an old state for a failure", async () => {
  await fake.deploy(declare());
  connection!.ConnectionState = "DEAUTHORIZED";
  taken();
  settles = ["DEAUTHORIZED", "AUTHORIZING", "AUTHORIZED"];
  await fake.deploy(declare(basic, "2"));
  expect(taken()).toEqual([
    [
      "UpdateConnection",
      expect.objectContaining({
        AuthorizationType: "BASIC",
        AuthParameters: {
          BasicAuthParameters: { Username: "shop", Password: "hunter-2" },
        },
      }),
    ],
  ]);
  expect(await everything()).not.toContain("hunter");
});

it("changes the description without the secret", async () => {
  await fake.deploy(declare());
  taken();
  await fake.deploy(declare({ ...basic, Description: "Orders" }));
  expect(fake.writes).toEqual([
    ["UpdateConnection", { Name: "orders", Description: "Orders" }],
  ]);
});

it("needs a new version of the secret to change the authorization", async () => {
  await fake.deploy(declare());
  taken();
  const renamed = { ...basic, BasicAuthParameters: { Username: "web" } };
  await expect(fake.deploy(declare(renamed))).rejects.toThrow("new `version`");
  expect(fake.writes).toEqual([]);
  await fake.deploy(declare(renamed, "2"));
  expect(connection!.AuthParameters.BasicAuthParameters.Username).toBe("web");
  await fake.deploy(declare(apiKey, "3"));
  expect(fake.writes.at(-1)![1]).toMatchObject({
    AuthorizationType: "API_KEY",
    AuthParameters: { ApiKeyAuthParameters: { ApiKeyValue: "hunter-3" } },
  });
});

it("restores an authorization that someone else changed", async () => {
  await fake.deploy(declare());
  taken();
  connection!.AuthorizationType = "API_KEY";
  connection!.AuthParameters = { ApiKeyAuthParameters: { ApiKeyName: "x" } };
  await fake.deployWithDrift(declare());
  expect(fake.writes[0]![1]).toMatchObject({
    AuthorizationType: "BASIC",
    AuthParameters: {
      BasicAuthParameters: { Username: "shop", Password: "hunter-1" },
    },
  });
});

it("doesn't drop HTTP parameters that someone else added", async () => {
  await fake.deploy(declare());
  taken();
  connection!.AuthParameters.InvocationHttpParameters = {
    HeaderParameters: [{ Key: "x-token", IsValueSecret: true }],
  };
  await expect(fake.deploy(declare(basic, "2"))).rejects.toThrow(
    "set outside Notation",
  );
  expect(fake.writes).toEqual([]);
});

it.each(["HeaderParameters", "QueryStringParameters", "BodyParameters"])(
  "doesn't drop %s that someone else added next to those in config",
  async (added) => {
    const inConfig =
      added === "HeaderParameters" ? "BodyParameters" : "HeaderParameters";
    const http = {
      [inConfig]: [{ Key: "team", Value: "shop", IsValueSecret: false }],
    };
    const config = {
      ...oauth,
      OAuthParameters: { ...oauth.OAuthParameters, OAuthHttpParameters: http },
      InvocationHttpParameters: http,
    };
    await fake.deploy(declare(config));
    taken();
    const { AuthParameters } = connection!;
    for (const [name, parent] of [
      ["InvocationHttpParameters", AuthParameters],
      ["OAuthHttpParameters", AuthParameters.OAuthParameters],
    ]) {
      const before = parent[name];
      parent[name] = {
        ...before,
        [added]: [{ Key: "token", IsValueSecret: true }],
      };
      await expect(fake.deploy(declare(config, "2"))).rejects.toThrow(
        `${name}.${added}`,
      );
      parent[name] = before;
    }
    expect(fake.writes).toEqual([]);
    await fake.deploy(declare(config, "2"));
    expect(fake.calls()).toEqual(["UpdateConnection"]);
  },
);

it.each([basic, apiKey])(
  "changes from OAuth with HTTP parameters to $AuthorizationType",
  async (config) => {
    await fake.deploy(declare(oauth));
    taken();
    await fake.deploy(declare(config, "2"));
    expect(fake.calls()).toEqual(["UpdateConnection"]);
    expect(connection!.AuthorizationType).toBe(config.AuthorizationType);
    expect(connection!.AuthParameters).not.toHaveProperty("OAuthParameters");
  },
);

describe("a private connection", () => {
  it("is ready only once it is active, and becomes public again", async () => {
    settles = ["AUTHORIZED", "ACTIVE"];
    const config = { ...basic, InvocationConnectivityParameters: PRIVATE };
    await fake.deploy(declare(config));
    expect(connection!.ConnectionState).toBe("ACTIVE");
    taken();
    await fake.deployWithDrift(declare(config));
    expect(fake.writes).toEqual([]);

    settles = ["AUTHORIZED"];
    await fake.deploy(declare());
    expect(fake.writes).toEqual([
      [
        "UpdateConnection",
        { Name: "orders", InvocationConnectivityParameters: PUBLIC },
      ],
    ]);
  });

  it("clears the way to a private OAuth endpoint", async () => {
    await fake.deploy(declare({ ...oauth, ConnectivityParameters: PRIVATE }));
    taken();
    await fake.deploy(declare(oauth, "2"));
    expect(fake.writes[0]![1].AuthParameters.ConnectivityParameters).toEqual(
      PUBLIC,
    );
  });

  it("reports that EventBridge can't reach the API", async () => {
    settles = ["FAILED_CONNECTIVITY"];
    await expect(
      fake.deploy(
        declare({ ...basic, InvocationConnectivityParameters: PRIVATE }),
      ),
    ).rejects.toThrow("FAILED_CONNECTIVITY");
    expect(await fake.record("connection")).toBeDefined();
  });
});

const headers = (IsValueSecret: boolean) => ({
  HeaderParameters: [{ Key: "x-team", Value: "shop", IsValueSecret }],
});

it.each([
  ["a secret header", { InvocationHttpParameters: headers(true) }, "its state"],
  ["a plain password", { Password: "hunter" }, "must be a credential"],
  ["no user", { BasicAuthParameters: undefined }, "needs BasicAuthParameters"],
  [
    "parameters of another type",
    { ApiKeyAuthParameters: { ApiKeyName: "x" } },
    "only for the AuthorizationType API_KEY",
  ],
  [
    "a private OAuth endpoint for BASIC",
    { ConnectivityParameters: PRIVATE },
    "InvocationConnectivityParameters",
  ],
])("refuses a config with %s", async (_name, config, message) => {
  await expect(fake.deploy(declare({ ...basic, ...config }))).rejects.toThrow(
    message,
  );
  expect(fake.writes).toEqual([]);
});

it("refuses a credential in a param that AWS returns", async () => {
  await expect(
    fake.deploy(() => {
      const source = new sources.Env("user", { config: { key: "SECRET" } });
      declare({
        ...basic,
        BasicAuthParameters: { Username: source.credentials.value },
      })();
    }),
  ).rejects.toThrow("can't take a credential");
});

it("refuses another name, and removed settings", async () => {
  const before = {
    ...basic,
    Description: "Orders",
    InvocationHttpParameters: headers(false),
  };
  await fake.deploy(declare(before));
  taken();
  await expect(
    fake.deploy(declare({ ...before, Name: "other" })),
  ).rejects.toThrow("can't rename");
  await expect(
    fake.deploy(declare({ ...before, Description: undefined })),
  ).rejects.toThrow("remove Description");
  await expect(
    fake.deploy(declare({ ...before, InvocationHttpParameters: undefined })),
  ).rejects.toThrow("remove InvocationHttpParameters");
  expect(fake.writes).toEqual([]);
});

it("deletes the connection once, and waits until it is gone", async () => {
  await fake.deploy(declare());
  taken();
  await fake.destroy();
  expect(fake.calls()).toEqual(["DeleteConnection"]);
  expect(connection).toBeUndefined();
});

it("leaves a connection alone that someone else made with the name", async () => {
  await fake.deploy(declare());
  taken();
  connection!.ConnectionArn = "arn:connection/orders/other";
  await fake.destroy().catch(() => {});
  expect(fake.reported()).toContain("created again outside Notation");
  expect(fake.writes).toEqual([]);
  expect(connection).toBeDefined();
});
