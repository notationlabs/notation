// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateConnectionInput,
  DescribeConnectionOutput,
  UpdateConnectionInput,
} from "@notation/blueprints-aws-eventbridge";
import { values } from "@notation/blueprints-aws-eventbridge/connection";
import {
  resource,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import { eventBridgeClient } from "src/resources/utils/aws-clients";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import {
  isSet,
  knownValue,
  refusePlainSecret,
} from "src/resources/utils/config-params";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { checkCreated, createdKey } from "src/resources/utils/finish-create";
import { finishLongCreate } from "src/resources/utils/finish-long-create";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import { keepContext, waiting } from "src/resources/utils/wait";

const KIND = "EventBridgeConnection";

const text = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(512),
  v.regex(/^[^\x00-\x08\x0A-\x1F:\x7F]+$/, "Expected text without colons"),
);

const httpParameters = v.pipe(
  v.array(
    v.strictObject({
      Key: v.pipe(v.string(), v.minLength(1)),
      /** The state contains this value as text, so it can't be a secret. */
      Value: v.string(),
      IsValueSecret: v.literal(
        false,
        "Notation would store a secret value in its state. Set only values that aren't secret, with IsValueSecret: false",
      ),
    }),
  ),
  v.maxLength(100),
);

const allHttpParameters = v.strictObject({
  HeaderParameters: v.optional(httpParameters),
  QueryStringParameters: v.optional(httpParameters),
  BodyParameters: v.optional(httpParameters),
});

const connectivity = v.strictObject({
  ResourceParameters: v.strictObject({
    ResourceConfigurationArn: v.pipe(
      v.string(),
      v.regex(
        /^arn:[a-z0-9-]+:vpc-lattice:[a-zA-Z0-9-]+:\d{12}:resourceconfiguration\/rcfg-[0-9a-z]{17}$/,
        "Expected the ARN of a resource configuration of VPC Lattice",
      ),
    ),
  }),
});

const settings = {
  BasicAuthParameters: v.strictObject({ Username: text }),
  OAuthParameters: v.strictObject({
    ClientID: text,
    AuthorizationEndpoint: v.pipe(
      v.string(),
      v.maxLength(2048),
      v.regex(/^https:\/\//, "Expected an HTTPS URL"),
    ),
    HttpMethod: v.picklist(values["AuthParameters.OAuthParameters.HttpMethod"]),
    OAuthHttpParameters: v.optional(allHttpParameters),
  }),
  ApiKeyAuthParameters: v.strictObject({ ApiKeyName: text }),
  InvocationHttpParameters: allHttpParameters,
  ConnectivityParameters: connectivity,
  InvocationConnectivityParameters: connectivity,
};

type Setting<Name extends keyof typeof settings> = v.InferOutput<
  (typeof settings)[Name]
>;

export type EventBridgeConnectionKey = { Name: string };

export type EventBridgeConnectionUpdateParams = {
  AuthorizationType: (typeof values)["AuthorizationType"][number];
  Description?: string;
  BasicAuthParameters?: Setting<"BasicAuthParameters">;
  Password?: string;
  OAuthParameters?: Setting<"OAuthParameters">;
  ClientSecret?: string;
  ApiKeyAuthParameters?: Setting<"ApiKeyAuthParameters">;
  ApiKeyValue?: string;
  InvocationHttpParameters?: Setting<"InvocationHttpParameters">;
  ConnectivityParameters?: Setting<"ConnectivityParameters"> | null;
  InvocationConnectivityParameters?: Setting<"InvocationConnectivityParameters"> | null;
  KmsKeyIdentifier?: string;
};

export type EventBridgeConnectionSchema = {
  Key: EventBridgeConnectionKey;
  CreateParams: EventBridgeConnectionKey & EventBridgeConnectionUpdateParams;
  UpdateParams: EventBridgeConnectionUpdateParams;
  ReadResult: { ConnectionArn: string; SecretArn?: string };
};

const eventBridgeConnection = resource<EventBridgeConnectionSchema>({
  type: "aws/eventBridge/EventBridgeConnection",
  provider: "@notation/aws/resources",
  deletes: "credentials and ARN, which API destinations use",
  requireCreateResult: true,
  untested: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;
const secret = { ...optional, sensitive: true, value: v.string() } as const;

const eventBridgeConnectionSchema = eventBridgeConnection.defineSchema({
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[.\-_A-Za-z0-9]{1,64}$/,
        "Expected 1 to 64 letters, digits, periods, hyphens and underscores",
      ),
    ),
    rejectReplace: () =>
      "EventBridge can't rename a connection, and API destinations use the ARN of this one. Declare another connection with a new ID and name, move the API destinations to it, and then remove this one.",
  },
  /** Decides which of the other parameters the connection needs. */
  AuthorizationType: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(values.AuthorizationType),
  },
  Description: { ...optional, value: v.pipe(v.string(), v.maxLength(512)) },
  /** For `BASIC`, together with `Password`. */
  BasicAuthParameters: { ...optional, value: settings.BasicAuthParameters },
  /** The password for `BASIC`, as a credential. */
  Password: secret,
  /** For `OAUTH_CLIENT_CREDENTIALS`, together with `ClientSecret`. */
  OAuthParameters: { ...optional, value: settings.OAuthParameters },
  /** The client secret for `OAUTH_CLIENT_CREDENTIALS`, as a credential. */
  ClientSecret: secret,
  /** For `API_KEY`, together with `ApiKeyValue`. */
  ApiKeyAuthParameters: { ...optional, value: settings.ApiKeyAuthParameters },
  /** The API key for `API_KEY`, as a credential. */
  ApiKeyValue: secret,
  /** What EventBridge adds to each request. None of it can be a secret. */
  InvocationHttpParameters: {
    ...optional,
    value: settings.InvocationHttpParameters,
  },
  /** The way to a private OAuth endpoint. */
  ConnectivityParameters: {
    ...optional,
    value: v.nullable(settings.ConnectivityParameters),
    default: null,
  },
  /** The way to a private API. */
  InvocationConnectivityParameters: {
    ...optional,
    value: v.nullable(settings.InvocationConnectivityParameters),
    default: null,
  },
  /** The ARN of the KMS key for the secret that holds the credentials. */
  KmsKeyIdentifier: {
    ...optional,
    value: v.pipe(
      v.string(),
      v.regex(/^arn:[^:]+:kms:[^:]*:[^:]*:key\/.+$/, "Expected a KMS key ARN"),
    ),
  },
  ConnectionArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  /** The secret in Secrets Manager in which EventBridge keeps the credentials. */
  SecretArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

const SECRETS = ["Password", "ClientSecret", "ApiKeyValue"] as const;

/** The parameters and the secret that each type of authorization needs. */
const NEEDS = {
  BASIC: ["BasicAuthParameters", "Password"],
  OAUTH_CLIENT_CREDENTIALS: ["OAuthParameters", "ClientSecret"],
  API_KEY: ["ApiKeyAuthParameters", "ApiKeyValue"],
} as const;

/** What a request can only send together with the secret. */
const AUTH = [
  "AuthorizationType",
  "BasicAuthParameters",
  "OAuthParameters",
  "ApiKeyAuthParameters",
  "InvocationHttpParameters",
  "ConnectivityParameters",
] as const;

/** The settings that deploy compares only in the parts that config has. */
const OBSERVED = [
  "Description",
  "BasicAuthParameters",
  "OAuthParameters",
  "ApiKeyAuthParameters",
  "InvocationHttpParameters",
  "KmsKeyIdentifier",
] as const;

/**
 * Untested. Replacement is disabled. The credentials with which EventBridge calls
 * an HTTPS API, and the way to an API in a private network. Deploy waits until
 * EventBridge has authorized the connection. It refuses a name that is taken.
 *
 * Follows the blueprint `aws/eventbridge/connection` at version 1.0.0.
 */
export const EventBridgeConnection = refuseCredentials(
  eventBridgeConnectionSchema.defineOperations({
    create: async (params, context) => {
      const { Name } = params;
      if (!createdKey(context)) await createConnection(params);
      await finishLongCreate(KIND, Name, context, async (created) =>
        checkReady(await describe(Name), created, 0),
      );
    },

    read: async ({ Name }, context, params) => {
      checkCreated(KIND, Name);
      const live = await describe(Name);
      checkSettled(live, context);
      const observed = {
        AuthorizationType: live.AuthorizationType,
        ...observedSettings(OBSERVED, settingsOf(live), params),
        ConnectivityParameters: connectivityOf(
          live.AuthParameters?.ConnectivityParameters,
        ),
        InvocationConnectivityParameters: connectivityOf(
          live.InvocationConnectivityParameters,
        ),
      };
      // Any change of the authorization needs the secret, and an update gets it
      // only if the read differs from it. So does a connection that failed.
      const same =
        !FAILED.includes(live.ConnectionState ?? "") &&
        AUTH.every((name) =>
          sameValue(observed[name] ?? null, params?.[name] ?? null),
        );
      return {
        Name,
        ...observed,
        ...Object.fromEntries(
          SECRETS.filter((name) => params?.[name] !== undefined).map((name) => [
            name,
            same ? params?.[name] : "",
          ]),
        ),
        ConnectionArn: live.ConnectionArn!,
        SecretArn: live.SecretArn,
      };
    },

    update: async ({ Name }, patch, params, state, context) =>
      keepContext(context, async () => {
        const live = await describe(Name);
        refuseForeign(live, state?.ConnectionArn);
        if (!context?.updated) {
          checkSettled(live, context);
          const request = updateRequest(live, patch, params);
          await change(() =>
            eventBridgeClient().updateConnection({ Name, ...request }),
          );
          throw waiting(
            `EventBridge to update the connection ${Name}`,
            context,
            {
              updated: true,
              updatedAt: Number(context?.waits ?? 0),
            },
          );
        }
        checkReady(live, context, STALE_READS);
      }),

    delete: async ({ Name }, state, context) =>
      keepContext(context, async () => {
        const live = await orMissing(describe(Name));
        if (!live) return;
        if (!context?.deleted) {
          refuseForeign(live, state?.ConnectionArn);
          if (live.ConnectionState !== "DELETING") {
            await remove(() => eventBridgeClient().deleteConnection({ Name }));
          }
        }
        throw waiting(`EventBridge to delete the connection ${Name}`, context, {
          deleted: true,
        });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing the connection would give it another ARN, and API destinations would still use the old one.";
      }
      if (!desired) return undefined;
      const before = previous.AuthorizationType;
      const unused: readonly string[] =
        !before || before === desired.AuthorizationType ? [] : NEEDS[before];
      const removed = OBSERVED.filter((name) => !unused.includes(name))
        .map((name) => removedMember(previous[name], desired[name], name))
        .find(Boolean);
      return removed
        ? `AWS doesn't say how to remove ${removed} from a connection. Set it to the value that you want instead of removing it.`
        : undefined;
    },

    deriveParams: ({ config }) => {
      for (const name of SECRETS) refusePlainSecret(config, name);
      checkConfig(config);
      return {};
    },
  }),
  {
    allowed: SECRETS,
    reason:
      "Only Password, ClientSecret and ApiKeyValue take one. Use one of these for the secret.",
  },
);

export type EventBridgeConnectionInstance = InstanceType<
  typeof EventBridgeConnection
>;

type Params = EventBridgeConnectionUpdateParams;
type Live = DescribeConnectionOutput;
type Context = ResourceOperationContext | undefined;

const CHANGING = [
  "CREATING",
  "UPDATING",
  "AUTHORIZING",
  "DEAUTHORIZING",
  "DELETING",
];
const FAILED = ["DEAUTHORIZED", "FAILED_CONNECTIVITY"];

/** How often a connection can look unchanged after an update. */
const STALE_READS = 3;

function checkConfig(config: Partial<Params>): void {
  const type = knownValue(config, "AuthorizationType");
  if (type === undefined) return;
  for (const [other, names] of Object.entries(NEEDS)) {
    for (const name of names) {
      if (isSet(config, name) === (other === type)) continue;
      throw new Error(
        other === type
          ? `The AuthorizationType ${type} needs ${name}.`
          : `${name} is only for the AuthorizationType ${other}, not for ${type}.`,
      );
    }
  }
  if (
    type !== "OAUTH_CLIENT_CREDENTIALS" &&
    knownValue(config, "ConnectivityParameters")
  ) {
    throw new Error(
      "ConnectivityParameters is the way to a private OAuth endpoint. Use InvocationConnectivityParameters for a private API.",
    );
  }
}

const describe = (Name: string): Promise<Live> =>
  readOrMissing(KIND, () => eventBridgeClient().describeConnection({ Name }));

const arnOf = (value: Live["InvocationConnectivityParameters"]) =>
  value?.ResourceParameters?.ResourceConfigurationArn || undefined;

/** Leaves out the association, which EventBridge makes. */
function connectivityOf(
  value: Live["InvocationConnectivityParameters"],
): Setting<"ConnectivityParameters"> | null {
  const ResourceConfigurationArn = arnOf(value);
  return ResourceConfigurationArn
    ? { ResourceParameters: { ResourceConfigurationArn } }
    : null;
}

function settingsOf(live: Live): Params {
  const { OAuthParameters, ...auth } = live.AuthParameters ?? {};
  const { ClientParameters, ...oauth } = OAuthParameters ?? {};
  return {
    ...auth,
    OAuthParameters: OAuthParameters && {
      ...oauth,
      ClientID: ClientParameters?.ClientID,
    },
    Description: live.Description,
    KmsKeyIdentifier: live.KmsKeyIdentifier,
  } as unknown as Params;
}

/** Waits while EventBridge changes the connection. */
function checkSettled(live: Live, context: Context): void {
  const { Name, ConnectionState: state } = live;
  // A private connection is ready only once it is ACTIVE.
  const connecting =
    state === "AUTHORIZED" && arnOf(live.InvocationConnectivityParameters);
  if (connecting || CHANGING.includes(state ?? "")) {
    throw waiting(`the connection ${Name}, which is ${state}`, context);
  }
}

/** Waits until the connection works, and throws if EventBridge gave up. */
function checkReady(live: Live, context: Context, staleReads: number): void {
  checkSettled(live, context);
  const { Name, ConnectionState: state } = live;
  if (!FAILED.includes(state ?? "")) return;
  const waits = Number(context?.waits ?? 0) - Number(context?.updatedAt ?? 0);
  if (waits <= staleReads && staleReads > 0) {
    throw waiting(`the connection ${Name}, which is ${state}`, context);
  }
  throw new Error(
    `EventBridge reports that the connection ${Name} is ${state}: ${live.StateReason ?? "no reason given"} Correct the credentials or the endpoint, and deploy again.`,
  );
}

/** Someone else can have made a connection with the name after ours was deleted. */
function refuseForeign(live: Live, arn: string | undefined): void {
  if (arn === undefined || live.ConnectionArn === arn) return;
  throw new Error(
    `The connection ${live.Name} was deleted and created again outside Notation, so deploy doesn't change or delete it. Delete it yourself if you don't need it, or use another name.`,
  );
}

type AuthParameters = CreateConnectionInput["AuthParameters"];

/** Returns the parameters of the type, with its secret. */
function authParameters(params: Params): AuthParameters {
  const { AuthorizationType, OAuthParameters, InvocationHttpParameters } =
    params;
  const name = NEEDS[AuthorizationType][1];
  if (params[name] === undefined) {
    throw new Error(
      `EventBridge changes the authorization of a connection only together with its secret, and this deploy has no value for ${name}, because its credential didn't change. Give the source of the credential a new version in the same deploy, such as with a new \`version\`.`,
    );
  }
  const shared = { InvocationHttpParameters };
  switch (AuthorizationType) {
    case "BASIC":
      return {
        ...shared,
        BasicAuthParameters: {
          ...params.BasicAuthParameters!,
          Password: params.Password!,
        },
      };
    case "API_KEY":
      return {
        ...shared,
        ApiKeyAuthParameters: {
          ...params.ApiKeyAuthParameters!,
          ApiKeyValue: params.ApiKeyValue!,
        },
      };
    case "OAUTH_CLIENT_CREDENTIALS": {
      const { ClientID, ...oauth } = OAuthParameters!;
      return {
        ...shared,
        OAuthParameters: {
          ...oauth,
          ClientParameters: { ClientID, ClientSecret: params.ClientSecret! },
        },
        ConnectivityParameters: params.ConnectivityParameters ?? undefined,
      };
    }
  }
}

const HTTP_LISTS = [
  "HeaderParameters",
  "QueryStringParameters",
  "BodyParameters",
] as const;

/**
 * AWS returns no value of a secret HTTP parameter, and doesn't say that it keeps
 * a list that a request leaves out.
 */
function refuseForeignHttp(live: Live, params: Params): void {
  const { InvocationHttpParameters, OAuthParameters } =
    live.AuthParameters ?? {};
  const pairs: [
    string,
    typeof InvocationHttpParameters,
    Setting<"InvocationHttpParameters"> | undefined,
  ][] = [
    [
      "InvocationHttpParameters",
      InvocationHttpParameters,
      params.InvocationHttpParameters,
    ],
  ];
  // Another type of authorization has no use for the OAuth parameters.
  if (params.OAuthParameters) {
    pairs.push([
      "OAuthHttpParameters",
      OAuthParameters?.OAuthHttpParameters,
      params.OAuthParameters.OAuthHttpParameters,
    ]);
  }
  const foreign = pairs.flatMap(([name, actual, wanted]) =>
    HTTP_LISTS.filter(
      (list) => actual?.[list]?.length && wanted?.[list] === undefined,
    ).map((list) => `${name}.${list}`),
  );
  if (foreign.length > 0) {
    throw new Error(
      `The connection ${live.Name} has HTTP parameters that were set outside Notation (${foreign.join(", ")}), and AWS doesn't say whether a change of the authorization keeps them. Set them in your code, or remove them from the connection, and deploy again.`,
    );
  }
}

/** An empty ARN makes EventBridge use the public endpoint again. */
const PUBLIC = { ResourceParameters: { ResourceConfigurationArn: "" } };

function updateRequest(
  live: Live,
  patch: object,
  params: Params,
): Omit<UpdateConnectionInput, "Name"> {
  // It isn't documented that AWS keeps what a request leaves out, so each
  // request has the values that deploy can read.
  const request: Omit<UpdateConnectionInput, "Name"> = {
    Description: params.Description ?? live.Description,
    KmsKeyIdentifier: params.KmsKeyIdentifier ?? live.KmsKeyIdentifier,
  };
  if ([...AUTH, ...SECRETS].some((name) => name in patch)) {
    refuseForeignHttp(live, params);
    const wasPrivate = arnOf(live.AuthParameters?.ConnectivityParameters);
    request.AuthorizationType = params.AuthorizationType;
    request.AuthParameters = {
      ...authParameters(params),
      ...(wasPrivate &&
        !params.ConnectivityParameters && { ConnectivityParameters: PUBLIC }),
    };
  }
  if ("InvocationConnectivityParameters" in patch) {
    request.InvocationConnectivityParameters =
      params.InvocationConnectivityParameters ?? PUBLIC;
  }
  return request;
}

async function createConnection(
  params: EventBridgeConnectionKey & Params,
): Promise<void> {
  const { Name } = params;
  const exists = `A connection named ${Name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the connection. Check it in EventBridge, and delete it only if it is yours.`;
  if (await orMissing(describe(Name))) throw new Error(exists);
  try {
    await eventBridgeClient().createConnection({
      Name,
      Description: params.Description,
      AuthorizationType: params.AuthorizationType,
      AuthParameters: authParameters(params),
      InvocationConnectivityParameters:
        params.InvocationConnectivityParameters ?? undefined,
      KmsKeyIdentifier: params.KmsKeyIdentifier,
    });
  } catch (error) {
    const known = matchError(error);
    // A plain error, because deploy takes over a resource that is reported as
    // existing.
    if (known?.kind === "already exists") {
      throw new Error(exists, { cause: error });
    }
    throw mapToStandardCreateError(error, { known });
  }
}
