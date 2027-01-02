import * as v from "valibot";
import { isPlainObject } from "@notation/resource";
import type { BucketPolicyDocument } from "src/resources/s3-policy-document";
import { optionalPackage } from "src/resources/utils/optional-package";

const values = (
  await optionalPackage(
    "opensearch",
    () => import("@notation/blueprints-aws-opensearch/domain"),
  )
).values;

const whole = v.pipe(v.number(), v.integer(), v.minValue(0));
const on = v.optional(v.boolean());
const text = v.optional(v.string());
const count = v.optional(whole);
const enabled = v.strictObject({ Enabled: v.boolean() });

const oneOrMore = v.union([
  v.string(),
  v.pipe(v.array(v.string()), v.minLength(1)),
]);
const principal = v.union([v.literal("*"), v.record(v.string(), oneOrMore)]);
const conditionValue = v.union([v.string(), v.number(), v.boolean()]);

const accessPolicy = v.strictObject({
  Version: v.picklist(["2012-10-17", "2008-10-17"]),
  Id: text,
  Statement: v.pipe(
    v.array(
      v.strictObject({
        Sid: text,
        Effect: v.picklist(["Allow", "Deny"]),
        Principal: v.optional(principal),
        NotPrincipal: v.optional(principal),
        Action: v.optional(oneOrMore),
        NotAction: v.optional(oneOrMore),
        Resource: v.optional(oneOrMore),
        NotResource: v.optional(oneOrMore),
        Condition: v.optional(
          v.record(
            v.string(),
            v.record(
              v.string(),
              v.union([conditionValue, v.array(conditionValue)]),
            ),
          ),
        ),
      }),
    ),
    v.minLength(1),
  ),
}) as unknown as v.GenericSchema<BucketPolicyDocument>;

/** The settings that an update can change, by the names of the params. */
export const settings = {
  ClusterConfig: v.strictObject({
    InstanceType: v.optional(v.picklist(values["ClusterConfig.InstanceType"])),
    InstanceCount: count,
    DedicatedMasterEnabled: on,
    DedicatedMasterType: v.optional(
      v.picklist(values["ClusterConfig.DedicatedMasterType"]),
    ),
    DedicatedMasterCount: count,
    ZoneAwarenessEnabled: on,
    ZoneAwarenessConfig: v.optional(
      v.strictObject({ AvailabilityZoneCount: count }),
    ),
    MultiAZWithStandbyEnabled: on,
    WarmEnabled: on,
    WarmType: v.optional(v.picklist(values["ClusterConfig.WarmType"])),
    WarmCount: count,
    ColdStorageOptions: v.optional(enabled),
    NodeOptions: v.optional(
      v.array(
        v.strictObject({
          NodeType: v.picklist(values["ClusterConfig.NodeOptions[].NodeType"]),
          NodeConfig: v.strictObject({
            Enabled: on,
            Type: v.optional(
              v.picklist(values["ClusterConfig.NodeOptions[].NodeConfig.Type"]),
            ),
            Count: count,
          }),
        }),
      ),
    ),
  }),
  EBSOptions: v.strictObject({
    EBSEnabled: on,
    VolumeType: v.optional(v.picklist(values["EBSOptions.VolumeType"])),
    /** In GiB, for each data node. */
    VolumeSize: count,
    Iops: count,
    /** In MiB a second, only for `gp3`. */
    Throughput: count,
  }),
  AccessPolicies: accessPolicy,
  IPAddressType: v.picklist(values.IPAddressType),
  SnapshotOptions: v.strictObject({ AutomatedSnapshotStartHour: whole }),
  VPCOptions: v.strictObject({
    SubnetIds: v.pipe(v.array(v.string()), v.minLength(1)),
    SecurityGroupIds: v.optional(v.pipe(v.array(v.string()), v.minLength(1))),
    EgressEnabled: on,
  }),
  CognitoOptions: v.strictObject({
    Enabled: v.boolean(),
    UserPoolId: text,
    IdentityPoolId: text,
    RoleArn: text,
  }),
  EncryptionAtRestOptions: v.strictObject({
    Enabled: v.boolean(),
    KmsKeyId: v.optional(
      v.pipe(
        v.string(),
        v.regex(
          /^(arn:[^:]+:kms:[^:]*:[^:]*:key\/)?[a-zA-Z0-9-]+$/,
          "Expected the ID or ARN of a KMS key, and not an alias",
        ),
      ),
    ),
    EncryptionMode: v.optional(
      v.picklist(values["EncryptionAtRestOptions.EncryptionMode"]),
    ),
  }),
  NodeToNodeEncryptionOptions: enabled,
  AdvancedOptions: v.record(v.string(), v.string()),
  LogPublishingOptions: v.record(
    v.picklist([
      "INDEX_SLOW_LOGS",
      "SEARCH_SLOW_LOGS",
      "ES_APPLICATION_LOGS",
      "AUDIT_LOGS",
    ]),
    v.strictObject({ CloudWatchLogsLogGroupArn: text, Enabled: on }),
  ),
  CatalogOptions: v.strictObject({
    Enabled: v.boolean(),
    Catalog: v.optional(
      v.strictObject({
        ServiceManagedS3Tables: v.strictObject({
          EncryptionConfiguration: v.optional(
            v.strictObject({ Enabled: on, KmsKeyArn: text }),
          ),
        }),
      }),
    ),
  }),
  DomainEndpointOptions: v.strictObject({
    EnforceHTTPS: on,
    TLSSecurityPolicy: v.optional(
      v.picklist(values["DomainEndpointOptions.TLSSecurityPolicy"]),
    ),
    CustomEndpointEnabled: on,
    CustomEndpoint: text,
    CustomEndpointCertificateArn: text,
  }),
  AdvancedSecurityOptions: v.strictObject({
    Enabled: v.boolean(),
    InternalUserDatabaseEnabled: on,
    SAMLOptions: v.optional(
      v.strictObject({
        Enabled: on,
        Idp: v.optional(
          v.strictObject({
            /** The XML that the identity provider publishes. */
            MetadataContent: v.string(),
            EntityId: v.string(),
          }),
        ),
        /** AWS never returns this. */
        MasterUserName: text,
        /** AWS never returns this. */
        MasterBackendRole: text,
        SubjectKey: text,
        RolesKey: text,
        SessionTimeoutMinutes: count,
      }),
    ),
    JWTOptions: v.optional(
      v.strictObject({
        Enabled: on,
        SubjectKey: text,
        RolesKey: text,
        JwksUrl: text,
        PublicKey: text,
      }),
    ),
    IAMFederationOptions: v.optional(
      v.strictObject({ Enabled: on, SubjectKey: text, RolesKey: text }),
    ),
  }),
  IdentityCenterOptions: v.strictObject({
    EnabledAPIAccess: v.boolean(),
    IdentityCenterInstanceARN: text,
    IdentityCenterInstanceRegion: text,
    SubjectKey: v.optional(
      v.picklist(values["IdentityCenterOptions.SubjectKey"]),
    ),
    RolesKey: v.optional(v.picklist(values["IdentityCenterOptions.RolesKey"])),
  }),
  AutoTuneOptions: v.strictObject({
    DesiredState: v.optional(
      v.picklist(values["AutoTuneOptions.DesiredState"]),
    ),
    UseOffPeakWindow: on,
    MaintenanceSchedules: v.optional(
      v.pipe(
        v.array(
          v.strictObject({
            StartAt: v.pipe(
              v.string(),
              v.check(
                (time) => utcSeconds(new Date(time)) === time,
                "Expected a time in UTC with whole seconds, such as 2027-01-31T02:00:00Z",
              ),
            ),
            Duration: v.strictObject({
              Value: whole,
              Unit: v.picklist(
                values["AutoTuneOptions.MaintenanceSchedules[].Duration.Unit"],
              ),
            }),
            CronExpressionForRecurrence: v.string(),
          }),
        ),
        v.maxLength(100),
      ),
    ),
  }),
  OffPeakWindowOptions: v.strictObject({
    Enabled: on,
    OffPeakWindow: v.optional(
      v.strictObject({
        /** In UTC. */
        WindowStartTime: v.strictObject({ Hours: whole, Minutes: whole }),
      }),
    ),
  }),
  SoftwareUpdateOptions: v.strictObject({
    AutoSoftwareUpdateEnabled: on,
    UseLatestServiceSoftwareForBlueGreen: on,
  }),
  AIMLOptions: v.strictObject({
    NaturalLanguageQueryGenerationOptions: v.optional(
      v.strictObject({
        DesiredState: v.picklist(
          values[
            "AIMLOptions.NaturalLanguageQueryGenerationOptions.DesiredState"
          ],
        ),
      }),
    ),
    S3VectorsEngine: v.optional(enabled),
    ServerlessVectorAcceleration: v.optional(enabled),
  }),
  DeploymentStrategyOptions: v.strictObject({
    DeploymentStrategy: v.picklist(
      values["DeploymentStrategyOptions.DeploymentStrategy"],
    ),
  }),
  UseCase: v.picklist(values.UseCase),
};

export type SettingName = keyof typeof settings;
export type Setting<Name extends SettingName> = v.InferOutput<
  (typeof settings)[Name]
>;

/**
 * Returns the members of a live value that the schema has, so that a request
 * never repeats what only an answer can have. A date becomes text, as in config.
 */
export function knownMembers(schema: unknown, value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (value instanceof Date) return utcSeconds(value);
  const { wrapped, entries, item, value: entry, type } = schema as Parts;
  if (wrapped) return knownMembers(wrapped, value);
  if (item && Array.isArray(value)) {
    return value.map((one) => knownMembers(item, one));
  }
  if (!isPlainObject(value)) return value;
  const parts = type === "record" ? undefined : entries;
  // A policy document has no parts here, and stays as it is.
  if (!parts && type !== "record") return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([name, member]) => {
      const part = parts ? parts[name] : entry;
      const known = part && knownMembers(part, member);
      return known === undefined ? [] : [[name, known]];
    }),
  );
}

/** The parts of a valibot schema that this module uses. */
type Parts = {
  type: string;
  wrapped?: unknown;
  entries?: Record<string, unknown>;
  item?: unknown;
  value?: unknown;
};

function utcSeconds(time: Date): string | undefined {
  return Number.isNaN(time.getTime())
    ? undefined
    : time.toISOString().replace(/\.\d{3}Z$/, "Z");
}
