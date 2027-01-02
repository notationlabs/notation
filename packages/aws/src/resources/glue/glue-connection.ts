// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import type {
  CreateConnectionInput,
  GetConnectionOutput,
  UpdateConnectionInput,
} from "@notation/blueprints-aws-glue";
import { readOrMissing, remove } from "src/resources/utils/calls";
import { inConfigOrder } from "src/resources/utils/config-order";
import { refusePlainSecret } from "src/resources/utils/config-params";
import { mapToStandardError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { resourceArn } from "src/resources/utils/resource-arn";
import { hideSentBack } from "src/resources/utils/sent-back";
import { tagMap, type Tags } from "src/resources/utils/tags";
import { checkState } from "src/resources/utils/wait";
import { glueClient } from "./client";
import {
  accountCatalogId,
  createNew,
  observed,
  plainText,
  readTags,
  setTags,
  withLiveMembers,
} from "./shared";

const values = (
  await optionalPackage(
    "glue",
    () => import("@notation/blueprints-aws-glue/connection"),
  )
).values;

/**
 * The properties that don't hold a secret. A property with another name could
 * hold one, and the state would have it as plain text.
 */
const PROPERTIES = [
  "CLUSTER_IDENTIFIER",
  "CONFIG_FILES",
  "CONNECTION_URL",
  "CONNECTOR_CLASS_NAME",
  "CONNECTOR_TYPE",
  "CONNECTOR_URL",
  "CUSTOM_JDBC_CERT",
  "CUSTOM_JDBC_CERT_STRING",
  "DATABASE",
  "ENDPOINT",
  "ENDPOINT_TYPE",
  "HOST",
  "INSTANCE_ID",
  "JDBC_CONNECTION_URL",
  "JDBC_DRIVER_CLASS_NAME",
  "JDBC_DRIVER_JAR_URI",
  "JDBC_ENFORCE_SSL",
  "JDBC_ENGINE",
  "JDBC_ENGINE_VERSION",
  "KAFKA_BOOTSTRAP_SERVERS",
  "KAFKA_CLIENT_KEYSTORE",
  "KAFKA_CUSTOM_CERT",
  "KAFKA_SASL_GSSAPI_KEYTAB",
  "KAFKA_SASL_GSSAPI_KRB5_CONF",
  "KAFKA_SASL_GSSAPI_PRINCIPAL",
  "KAFKA_SASL_GSSAPI_SERVICE",
  "KAFKA_SASL_MECHANISM",
  "KAFKA_SASL_SCRAM_SECRETS_ARN",
  "KAFKA_SKIP_CUSTOM_CERT_VALIDATION",
  "KAFKA_SSL_ENABLED",
  "PORT",
  "REGION",
  "ROLE_ARN",
  "SECRET_ID",
  "SKIP_CUSTOM_JDBC_CERT_VALIDATION",
  "USERNAME",
  "WORKGROUP_NAME",
] as const;

const text = v.pipe(v.string(), v.minLength(1));

const settings = {
  ConnectionProperties: v.strictObject(
    Object.fromEntries(
      PROPERTIES.map((name) => [name, v.optional(plainText)]),
    ) as Record<
      (typeof PROPERTIES)[number],
      v.OptionalSchema<typeof plainText, undefined>
    >,
  ),
  PhysicalConnectionRequirements: v.strictObject({
    SubnetId: v.optional(text),
    SecurityGroupIdList: v.optional(
      v.pipe(v.array(text), v.minLength(1), v.maxLength(50)),
    ),
    /** Leave it out to use the zone of the subnet. */
    AvailabilityZone: v.optional(text),
  }),
  AuthenticationConfiguration: v.strictObject({
    AuthenticationType: v.picklist(
      values["AuthenticationConfiguration.AuthenticationType"],
    ),
    /** The secret in AWS Secrets Manager that has the credentials. */
    SecretArn: v.optional(
      v.pipe(
        v.string(),
        v.regex(
          /^arn:[^:]+:secretsmanager:/,
          "Expected the ARN of a secret in AWS Secrets Manager",
        ),
      ),
    ),
    KmsKeyArn: v.optional(v.pipe(v.string(), v.startsWith("arn:"))),
    OAuth2Properties: v.optional(
      v.strictObject({
        // AUTHORIZATION_CODE needs a code, which is a secret for a single use.
        OAuth2GrantType: v.picklist([
          "CLIENT_CREDENTIALS",
          "JWT_BEARER",
          "REFRESH_TOKEN",
          "TOKEN_EXCHANGE",
        ]),
        OAuth2ClientApplication: v.optional(
          v.strictObject({
            UserManagedClientApplicationClientId: v.optional(text),
            AWSManagedClientApplicationReference: v.optional(text),
          }),
        ),
        TokenUrl: v.optional(v.pipe(plainText, v.startsWith("http"))),
      }),
    ),
    CredentialBrokerProperties: v.optional(
      v.strictObject({
        CredentialProviderArn: v.pipe(v.string(), v.startsWith("arn:")),
        OAuth2GrantType: v.optional(
          v.picklist(
            values[
              "AuthenticationConfiguration.CredentialBrokerProperties.OAuth2GrantType"
            ],
          ),
        ),
        Scopes: v.optional(
          v.pipe(v.array(text), v.minLength(1), v.maxLength(20)),
        ),
      }),
    ),
  }),
};

type Setting<Name extends keyof typeof settings> = v.InferOutput<
  (typeof settings)[Name]
>;

export type GlueConnectionKey = { CatalogId: string; Name: string };

type Settings = {
  ConnectionType: (typeof values)["ConnectionType"][number];
  ConnectionProperties: Setting<"ConnectionProperties">;
  Description?: string;
  MatchCriteria?: string[];
  PhysicalConnectionRequirements?: Setting<"PhysicalConnectionRequirements">;
  AuthenticationConfiguration?: Setting<"AuthenticationConfiguration">;
};

export type GlueConnectionUpdateParams = Settings & {
  Password?: string;
  Tags?: Tags;
};

export type GlueConnectionSchema = {
  Key: GlueConnectionKey;
  CreateParams: GlueConnectionKey & GlueConnectionUpdateParams;
  UpdateParams: GlueConnectionUpdateParams;
  ReadResult: {};
};

const glueConnection = resource<GlueConnectionSchema>({
  type: "aws/glue/GlueConnection",
  provider: "@notation/aws/resources/glue",
  deletes: false,
  requireCreateResult: true,
  untested: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;

const glueConnectionSchema = glueConnection.defineSchema({
  /** The ID of the account that has the Data Catalog. */
  CatalogId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: accountCatalogId,
  },
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    // Deploy finds the tags by an ARN, which can't have other characters.
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w.@+=,-]{1,255}$/,
        "Expected up to 255 letters, digits and . _ - @ + = and commas",
      ),
    ),
  },
  ConnectionType: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(values.ConnectionType),
  },
  /** Such as `JDBC_CONNECTION_URL`. Put a password into `Password`. */
  ConnectionProperties: {
    propertyType: "param",
    presence: "required",
    value: settings.ConnectionProperties,
  },
  /** The `PASSWORD` property, which must come from a credential source. */
  Password: { ...optional, sensitive: true, value: text },
  Description: { ...optional, value: v.pipe(v.string(), v.maxLength(2048)) },
  /** Words that a job can use to choose the connection. */
  MatchCriteria: { ...optional, value: v.pipe(v.array(text), v.maxLength(10)) },
  /** The subnet and the security groups that the connection uses. */
  PhysicalConnectionRequirements: {
    ...optional,
    value: settings.PhysicalConnectionRequirements,
  },
  /** How Glue signs in, with the credentials in AWS Secrets Manager. */
  AuthenticationConfiguration: {
    ...optional,
    value: settings.AuthenticationConfiguration,
  },
  Tags: {
    ...optional,
    default: {},
    value: v.record(v.string(), v.string()),
  },
} as const);

type LiveConnection = NonNullable<GetConnectionOutput["Connection"]>;

const readConnection = async (
  { CatalogId, Name }: GlueConnectionKey,
  HidePassword = true,
): Promise<LiveConnection> =>
  (
    await readOrMissing("GlueConnection", () =>
      glueClient().getConnection({ CatalogId, Name, HidePassword }),
    )
  ).Connection;

const arnOf = (key: GlueConnectionKey) =>
  resourceArn(
    "arn:{partition}:glue:{region}:{CatalogId}:connection/{Name}",
    key,
  );

const SETTINGS = [
  "ConnectionType",
  "ConnectionProperties",
  "Description",
  "MatchCriteria",
  "PhysicalConnectionRequirements",
  "AuthenticationConfiguration",
] as const satisfies readonly (keyof Settings)[];

const checkReady = (
  name: string,
  live: LiveConnection,
  context: Parameters<typeof checkState>[3],
) =>
  checkState(
    `the connection ${name}`,
    live.Status,
    { changing: ["IN_PROGRESS"], failed: ["FAILED"] },
    context,
  );

const glueConnectionOperations = glueConnectionSchema.defineOperations({
  create: async (params) => {
    const problem = invalidSettings(params);
    if (problem) throw new Error(problem);
    const { CatalogId, Name, Password, Tags } = params;
    await createNew(
      `a connection named ${Name}`,
      () => readConnection(params),
      () =>
        glueClient().createConnection({
          CatalogId,
          ConnectionInput: {
            Name,
            Description: params.Description,
            ConnectionType: params.ConnectionType,
            MatchCriteria: params.MatchCriteria,
            ConnectionProperties: withPassword(
              params.ConnectionProperties,
              Password,
            ),
            PhysicalConnectionRequirements:
              params.PhysicalConnectionRequirements,
            AuthenticationConfiguration: params.AuthenticationConfiguration,
          } as CreateConnectionInput["ConnectionInput"],
          Tags: tagMap(Tags),
        }),
    );
  },

  // The password stays out, so deploy can't see a change to it.
  read: async (key, context, params) => {
    const live = await readConnection(key);
    checkReady(key.Name, live, context);
    return {
      CatalogId: key.CatalogId,
      Name: key.Name,
      ...inConfigOrder(observed<Settings>(SETTINGS, live, params), params, [
        "PhysicalConnectionRequirements.SecurityGroupIdList",
      ]),
      Tags: await readTags(await arnOf(key)),
    };
  },

  update: async (key, patch, params, state, context) => {
    const { CatalogId, Name } = key;
    const problem = invalidSettings(params);
    if (problem) throw new Error(problem);
    if (Object.keys(patch).some((name) => name !== "Tags")) {
      if (!context?.updated) {
        const live = await readConnection(key, false);
        const ConnectionInput = connectionInput(Name, live, {
          patch,
          params,
          previous: state,
        });
        try {
          await glueClient().updateConnection({
            CatalogId,
            Name,
            ConnectionInput,
          });
        } catch (error) {
          // Glue can quote a value that the update sends back.
          throw hideSentBack(mapToStandardError(error), [
            params.Password,
            secretsOf(live),
            live.SparkProperties,
            live.AthenaProperties,
            live.PythonProperties,
            live.AuthenticationConfiguration?.OAuth2Properties
              ?.TokenUrlParametersMap,
          ]);
        }
      }
      const live = await readConnection(key);
      checkReady(Name, live, { ...context, updated: true });
    }
    if ("Tags" in patch) await setTags(await arnOf(key), params.Tags);
  },

  delete: ({ CatalogId, Name }) =>
    remove(() =>
      glueClient().deleteConnection({ CatalogId, ConnectionName: Name }),
    ),

  rejectChange: (_previous, desired, { replace }) =>
    replace || !desired ? undefined : invalidSettings(desired),

  deriveParams: ({ config }) => {
    refusePlainSecret(config, "Password");
    return {};
  },
});

/**
 * Untested. Replacement is disabled. Tells Glue jobs, crawlers and federated
 * catalogs how to reach a data store. Create fails when a connection has the
 * name, and deploy doesn't take it over. Delete succeeds when the connection is
 * already gone.
 *
 * Follows the blueprint `aws/glue/connection` at version 1.0.0.
 */
export const GlueConnection = refuseCredentials(glueConnectionOperations, {
  allowed: ["Password"],
  reason: "Notation would store it in its state. Only Password can take one.",
});

export type GlueConnectionInstance = InstanceType<typeof GlueConnection>;

const withPassword = (
  properties: Record<string, string | undefined>,
  Password: string | undefined,
) => ({
  ...properties,
  ...(Password !== undefined && { PASSWORD: Password }),
});

/** The properties of a live connection that hold a password. */
const secretsOf = (live: LiveConnection): Record<string, string> =>
  Object.fromEntries(
    Object.entries(live.ConnectionProperties ?? {}).filter(([name]) =>
      name.endsWith("PASSWORD"),
    ),
  );

/**
 * Returns the whole connection, because an update removes what it leaves out.
 * Settings that config never had keep their live values.
 */
function connectionInput(
  Name: string,
  live: LiveConnection,
  {
    patch,
    params,
    previous,
  }: {
    patch: object;
    params: GlueConnectionUpdateParams;
    previous: Partial<GlueConnectionUpdateParams>;
  },
): UpdateConnectionInput["ConnectionInput"] {
  const { ConnectionType, AuthenticationConfiguration: authentication } =
    params;
  // The other settings of another type would make no sense.
  const sameType = live.ConnectionType === ConnectionType;
  const properties = {
    ...(sameType
      ? withLiveMembers<Record<string, string | undefined>>(
          live.ConnectionProperties,
          { ...previous.ConnectionProperties, ...secretsOf(live) },
          params.ConnectionProperties,
        )
      : params.ConnectionProperties),
    ...passwords(live, patch, params, sameType),
  };
  const physical = params.PhysicalConnectionRequirements;
  const livePhysical = { ...live.PhysicalConnectionRequirements };
  // Glue can fill in the zone of the subnet.
  if (physical?.SubnetId !== livePhysical.SubnetId) {
    delete livePhysical.AvailabilityZone;
  }
  const liveAuthentication = live.AuthenticationConfiguration;
  return {
    Name,
    ConnectionType,
    Description: withLiveMembers(
      live.Description,
      previous.Description,
      params.Description,
    ),
    MatchCriteria: withLiveMembers(
      live.MatchCriteria,
      previous.MatchCriteria,
      params.MatchCriteria,
    ),
    ConnectionProperties: properties,
    SparkProperties: sameType ? live.SparkProperties : undefined,
    AthenaProperties: sameType ? live.AthenaProperties : undefined,
    PythonProperties: sameType ? live.PythonProperties : undefined,
    PhysicalConnectionRequirements: physical
      ? withLiveMembers<object>(
          livePhysical,
          previous.PhysicalConnectionRequirements,
          physical,
        )
      : previous.PhysicalConnectionRequirements
        ? undefined
        : live.PhysicalConnectionRequirements,
    AuthenticationConfiguration: authentication
      ? authentication.AuthenticationType ===
        liveAuthentication?.AuthenticationType
        ? withLiveMembers<object>(
            liveAuthentication,
            previous.AuthenticationConfiguration,
            authentication,
          )
        : authentication
      : previous.AuthenticationConfiguration
        ? undefined
        : liveAuthentication,
  } as UpdateConnectionInput["ConnectionInput"];
}

/**
 * Returns the passwords to send. Deploy has the value of an unchanged credential
 * only in the deploy that issued it, so the update sends back the live one.
 */
function passwords(
  live: LiveConnection,
  patch: object,
  { Password, ConnectionProperties }: GlueConnectionUpdateParams,
  sameType: boolean,
): Record<string, string> {
  const sent: Record<string, string> = {};
  const given = "Password" in patch || ConnectionProperties.SECRET_ID != null;
  for (const [name, value] of Object.entries(secretsOf(live))) {
    const own = name === "PASSWORD" || name === "ENCRYPTED_PASSWORD";
    if (own ? given : !sameType) continue;
    if (name.startsWith("ENCRYPTED_")) {
      throw new Error(
        `Glue returns only the encrypted ${name.slice("ENCRYPTED_".length)} of the connection, and Notation can't confirm that an update keeps it. ${own ? "Raise the version of the source of Password, so that deploy has the value" : "Change the connection in Glue"}, then deploy again.`,
      );
    }
    sent[name] = value;
  }
  if ("Password" in patch && Password) sent.PASSWORD = Password;
  return sent;
}

/** Why the settings don't go together, as far as they are known. */
function invalidSettings(
  params: Partial<GlueConnectionUpdateParams>,
): string | undefined {
  const { ConnectionProperties, AuthenticationConfiguration, Password } =
    params;
  if (Password != null && ConnectionProperties?.SECRET_ID != null) {
    return "Set either Password or SECRET_ID in ConnectionProperties.";
  }
  const { AuthenticationType, SecretArn, CredentialBrokerProperties } =
    AuthenticationConfiguration ?? {};
  return typeof AuthenticationType === "string" &&
    AuthenticationType !== "IAM" &&
    !SecretArn &&
    !CredentialBrokerProperties
    ? `AuthenticationType ${AuthenticationType} needs a SecretArn. Put the credentials into AWS Secrets Manager.`
    : undefined;
}
